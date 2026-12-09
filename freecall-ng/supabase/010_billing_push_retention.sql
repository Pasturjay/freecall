-- freecall.ng migration 010: plan limits, Whop billing, automatic recording retention, locked-phone push.
-- Run after 009. Safe to re-run.

-- ---------- Plans: line up with the Whop checkout plans ----------
insert into public.plans(code, name, price_usd, max_agents, included_minutes, retention_days, sort) values
  ('free', 'Free', 0, 1, 500, 7, 1),
  ('starter', 'Starter', 5, 3, 3000, 30, 2),
  ('growth', 'Growth', 15, 10, 15000, 90, 3),
  ('business', 'Business', 39, 30, 60000, 365, 4)
on conflict (code) do update set name = excluded.name, price_usd = excluded.price_usd, max_agents = excluded.max_agents,
  included_minutes = excluded.included_minutes, retention_days = excluded.retention_days;

alter table public.businesses add column if not exists whop_membership_id text;
alter table public.businesses add column if not exists plan_updated_at timestamptz;
alter table public.calls add column if not exists pushed_at timestamptz;

-- ---------- Team size limit ----------
create or replace function public.enforce_member_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare lim int;
begin
  select p.max_agents into lim from public.businesses b join public.plans p on p.code = b.plan where b.id = new.business_id;
  if lim is not null and (select count(*) from public.members m where m.business_id = new.business_id and m.user_id <> new.user_id) >= lim then
    raise exception 'Your plan allows up to % team members. Upgrade your plan to add more.', lim;
  end if;
  return new;
end $$;
drop trigger if exists members_limit on public.members;
create trigger members_limit before insert or update of business_id on public.members
  for each row execute function public.enforce_member_limit();

-- ---------- What the business sees on its plan ----------
create or replace function public.my_plan() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare bid uuid := public.my_business_id(); r jsonb;
begin
  if bid is null then return null; end if;
  select jsonb_build_object(
    'code', p.code, 'name', p.name, 'price_usd', p.price_usd,
    'max_agents', p.max_agents, 'included_minutes', p.included_minutes, 'retention_days', p.retention_days,
    'members', (select count(*) from public.members where business_id = bid),
    'minutes_used', coalesce((select round(sum(duration_seconds) / 60.0) from public.calls
        where business_id = bid and created_at >= date_trunc('month', now())), 0))
  into r from public.businesses b join public.plans p on p.code = b.plan where b.id = bid;
  return r;
end $$;
grant execute on function public.my_plan() to authenticated;

-- ---------- Billing (called only by /api/whop-webhook with the service key) ----------
-- The buyer pays on Whop with the same email as their freecall.ng account. Their business gets the plan.
create or replace function public.billing_apply(p_email text, p_plan text, p_membership text, p_active boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid; bid uuid;
begin
  if p_active then
    if not exists (select 1 from public.plans where code = p_plan) then return jsonb_build_object('ok', false, 'reason', 'unknown plan'); end if;
    select id into uid from auth.users where lower(email) = lower(trim(p_email)) limit 1;
    if uid is null then return jsonb_build_object('ok', false, 'reason', 'no account with that email'); end if;
    select m.business_id into bid from public.members m where m.user_id = uid and m.role = 'owner';
    if bid is null then return jsonb_build_object('ok', false, 'reason', 'that user does not own a business'); end if;
    update public.businesses set plan = p_plan, whop_membership_id = p_membership, plan_updated_at = now() where id = bid;
    return jsonb_build_object('ok', true, 'business', bid);
  else
    update public.businesses set plan = 'free', plan_updated_at = now() where whop_membership_id = p_membership returning id into bid;
    return jsonb_build_object('ok', bid is not null, 'business', bid);
  end if;
end $$;
revoke all on function public.billing_apply(text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.billing_apply(text, text, text, boolean) to service_role;

-- ---------- Automatic recording retention ----------
create or replace function public.expired_recordings(p_limit int default 200) returns table(call_id uuid, path text)
language sql stable security definer set search_path = public as $$
  select c.id, c.recording_path
  from public.calls c
  join public.businesses b on b.id = c.business_id
  join public.plans p on p.code = b.plan
  where c.recording_path is not null and p.retention_days is not null
    and c.created_at < now() - make_interval(days => p.retention_days)
  order by c.created_at limit greatest(1, least(p_limit, 500)) $$;
revoke all on function public.expired_recordings(int) from public, anon, authenticated;
grant execute on function public.expired_recordings(int) to service_role;

create or replace function public.clear_recordings(p_ids uuid[]) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.calls set recording_path = null where id = any(p_ids);
  get diagnostics n = row_count; return n;
end $$;
revoke all on function public.clear_recordings(uuid[]) from public, anon, authenticated;
grant execute on function public.clear_recordings(uuid[]) to service_role;

-- ---------- Push to locked phones ----------
create table if not exists public.push_subs (
  endpoint text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  business_id uuid not null references public.businesses(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists push_subs_business_idx on public.push_subs(business_id);
alter table public.push_subs enable row level security; -- no policies: only the functions below touch it

create or replace function public.save_push_sub(p_endpoint text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.my_business_id() is null then raise exception 'Sign in first.'; end if;
  if p_endpoint is null or p_endpoint !~ '^https://' or char_length(p_endpoint) > 1000 then raise exception 'Bad subscription.'; end if;
  insert into public.push_subs(endpoint, user_id, business_id) values (p_endpoint, auth.uid(), public.my_business_id())
  on conflict (endpoint) do update set user_id = excluded.user_id, business_id = excluded.business_id;
end $$;
grant execute on function public.save_push_sub(text) to authenticated;

create or replace function public.drop_push_sub(p_endpoint text) returns void
language sql security definer set search_path = public as $$
  delete from public.push_subs where endpoint = p_endpoint and user_id = auth.uid() $$;
grant execute on function public.drop_push_sub(text) to authenticated;

-- Returns the phones to wake for a call that is still waiting. Works once per call.
create or replace function public.push_targets(p_call_id uuid) returns table(endpoint text)
language plpgsql security definer set search_path = public as $$
declare bid uuid;
begin
  update public.calls set pushed_at = now()
    where id = p_call_id and status = 'waiting' and pushed_at is null and created_at > now() - interval '3 minutes'
    returning business_id into bid;
  if bid is null then return; end if;
  return query select s.endpoint from public.push_subs s where s.business_id = bid;
end $$;
revoke all on function public.push_targets(uuid) from public, anon, authenticated;
grant execute on function public.push_targets(uuid) to service_role;

create or replace function public.push_forget(p_endpoints text[]) returns void
language sql security definer set search_path = public as $$
  delete from public.push_subs where endpoint = any(p_endpoints) $$;
revoke all on function public.push_forget(text[]) from public, anon, authenticated;
grant execute on function public.push_forget(text[]) to service_role;

notify pgrst, 'reload schema';

-- ---------- Close a hole: owners could edit their own plan, suspension and slug straight through the API ----------
-- Row rules decide WHICH rows a user may change. These grants decide WHICH COLUMNS. Everything else
-- (plan, suspended, slug, billing and admin fields) can now only be changed by the admin functions.
revoke update on public.businesses from anon, authenticated;
grant update (name, greeting, timezone, always_open, open_time, close_time, open_days, recording_enabled) on public.businesses to authenticated;
revoke update on public.calls from anon, authenticated;
grant update (notes, recording_path) on public.calls to authenticated;
revoke update on public.messages from anon, authenticated;
grant update (status) on public.messages to authenticated;
notify pgrst, 'reload schema';
