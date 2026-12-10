-- freecall.ng migration 012: pay with Bachs (one-off 30-day plans), plan expiry, beta cap, admin plan expiry.
-- Run after 011. Safe to re-run.

alter table public.businesses add column if not exists plan_expires_at timestamptz;

-- Every payment event is processed once, even if the provider delivers it twice.
create table if not exists public.billing_events (
  id text primary key,
  source text not null,
  business_id uuid,
  plan text,
  at timestamptz not null default now()
);
alter table public.billing_events enable row level security; -- no policies: service role only

-- Called by /api/bachs-webhook. Adds p_days of the plan. Paying again for the same plan extends it.
create or replace function public.billing_credit(p_event text, p_source text, p_business uuid, p_plan text, p_days int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare cur public.businesses%rowtype; base timestamptz;
begin
  if not exists (select 1 from public.plans where code = p_plan and price_usd > 0) then return jsonb_build_object('ok', false, 'reason', 'unknown plan'); end if;
  if p_days is null or p_days < 1 or p_days > 400 then return jsonb_build_object('ok', false, 'reason', 'bad days'); end if;
  insert into public.billing_events(id, source, business_id, plan) values (p_event, p_source, p_business, p_plan) on conflict (id) do nothing;
  if not found then return jsonb_build_object('ok', true, 'duplicate', true); end if;
  select * into cur from public.businesses where id = p_business for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'business not found'); end if;
  base := case when cur.plan = p_plan and cur.plan_expires_at is not null and cur.plan_expires_at > now() then cur.plan_expires_at else now() end;
  update public.businesses set plan = p_plan, plan_expires_at = base + make_interval(days => p_days), whop_membership_id = null, plan_updated_at = now() where id = p_business;
  return jsonb_build_object('ok', true, 'expires_at', base + make_interval(days => p_days));
end $$;
revoke all on function public.billing_credit(text, text, uuid, text, int) from public, anon, authenticated;
grant execute on function public.billing_credit(text, text, uuid, text, int) to service_role;

-- Run daily by /api/purge. Paid-by-Bachs plans that ran out go back to Free. Whop plans have no expiry here.
create or replace function public.expire_plans() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.businesses set plan = 'free', plan_expires_at = null, plan_updated_at = now()
    where plan <> 'free' and plan_expires_at is not null and plan_expires_at < now();
  get diagnostics n = row_count; return n;
end $$;
revoke all on function public.expire_plans() from public, anon, authenticated;
grant execute on function public.expire_plans() to service_role;

-- Used by /api/bachs-checkout: which business does this signed-in owner run?
create or replace function public.owner_business(p_user uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select business_id from public.members where user_id = p_user and role = 'owner' $$;
revoke all on function public.owner_business(uuid) from public, anon, authenticated;
grant execute on function public.owner_business(uuid) to service_role;

-- my_plan now also reports when the plan ends.
create or replace function public.my_plan() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare bid uuid := public.my_business_id(); r jsonb;
begin
  if bid is null then return null; end if;
  select jsonb_build_object(
    'code', p.code, 'name', p.name, 'price_usd', p.price_usd,
    'max_agents', p.max_agents, 'included_minutes', p.included_minutes, 'retention_days', p.retention_days,
    'expires_at', b.plan_expires_at,
    'members', (select count(*) from public.members where business_id = bid),
    'minutes_used', coalesce((select round(sum(duration_seconds) / 60.0) from public.calls
        where business_id = bid and created_at >= date_trunc('month', now())), 0))
  into r from public.businesses b join public.plans p on p.code = b.plan where b.id = bid;
  return r;
end $$;
grant execute on function public.my_plan() to authenticated;

-- ---------- Admin: set plan end date ----------
create or replace function public.admin_set_plan_expiry(p_id uuid, p_days int) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  update public.businesses set plan_expires_at = case when p_days is null or p_days <= 0 then null else now() + make_interval(days => p_days) end,
    plan_updated_at = now() where id = p_id;
  perform public.admin_audit('set_plan_expiry', p_id::text, jsonb_build_object('days', p_days));
end $$;
grant execute on function public.admin_set_plan_expiry(uuid, int) to authenticated;

-- ---------- Beta cap: stop new businesses once the beta is full ----------
create or replace function public.admin_set_setting(p_key text, p_value jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  if p_key not in ('announcement', 'signups_open', 'max_businesses') then raise exception 'Unknown setting.'; end if;
  insert into public.platform_settings(key, value, updated_at) values (p_key, p_value, now())
    on conflict (key) do update set value = excluded.value, updated_at = now();
  perform public.admin_audit('set_setting', p_key, p_value);
end $$;

insert into public.platform_settings(key, value) values ('max_businesses', '1000'::jsonb) on conflict (key) do nothing;

create or replace function public.admin_beta_cap() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_admin();
  return jsonb_build_object('cap', (select (value #>> '{}')::int from public.platform_settings where key = 'max_businesses'),
                            'count', (select count(*) from public.businesses));
end $$;
grant execute on function public.admin_beta_cap() to authenticated;

create or replace function public.enforce_beta_cap() returns trigger
language plpgsql security definer set search_path = public as $$
declare cap int;
begin
  select (value #>> '{}')::int into cap from public.platform_settings where key = 'max_businesses';
  if cap is not null and cap > 0 and (select count(*) from public.businesses) >= cap then
    raise exception 'The beta is full right now. Please join the early access list and we will invite you soon.';
  end if;
  return new;
end $$;
drop trigger if exists businesses_beta_cap on public.businesses;
create trigger businesses_beta_cap before insert on public.businesses
  for each row execute function public.enforce_beta_cap();

-- Indexes that keep the queue, reports and cleanup fast as data grows.
create index if not exists calls_waiting_idx on public.calls(business_id) where status = 'waiting';
create index if not exists calls_recording_idx on public.calls(created_at) where recording_path is not null;
create index if not exists businesses_expiry_idx on public.businesses(plan_expires_at) where plan_expires_at is not null;

notify pgrst, 'reload schema';
