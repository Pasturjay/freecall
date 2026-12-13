-- freecall.ng migration 015: departments and routing, customer records and follow-ups, audit log, call events and usage ledger,
-- API keys, MFA gate, data export and deletion. Run once in Supabase SQL Editor (after 014). Safe to re-run.
create extension if not exists pgcrypto with schema extensions;

-- ---------- MFA gate: if a user enrolled an authenticator app, sensitive tables need the second step ----------
create or replace function public.mfa_ok() returns boolean language sql stable security definer set search_path = public, auth as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
      or not exists (select 1 from auth.mfa_factors where user_id = auth.uid() and status = 'verified')
$$;
grant execute on function public.mfa_ok() to authenticated;
drop policy if exists integ_mfa on public.integrations;
do $$ begin
  if to_regclass('public.integrations') is not null then
    execute 'create policy integ_mfa on public.integrations as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())';
  end if;
end $$;

-- ---------- Departments and routing ----------
create table if not exists public.departments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  created_at timestamptz not null default now(),
  unique (business_id, name)
);
create table if not exists public.member_departments (
  user_id uuid not null references auth.users(id) on delete cascade,
  department_id uuid not null references public.departments(id) on delete cascade,
  primary key (user_id, department_id)
);
alter table public.calls add column if not exists department_id uuid references public.departments(id) on delete set null;
alter table public.departments enable row level security;
alter table public.member_departments enable row level security;
drop policy if exists dept_sel on public.departments; drop policy if exists dept_mgr on public.departments; drop policy if exists dept_mfa on public.departments;
create policy dept_sel on public.departments for select to authenticated using (business_id = public.my_business_id());
create policy dept_mgr on public.departments for all to authenticated using (public.is_manager(business_id)) with check (public.is_manager(business_id));
create policy dept_mfa on public.departments as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok());
drop policy if exists md_sel on public.member_departments; drop policy if exists md_mgr on public.member_departments;
create policy md_sel on public.member_departments for select to authenticated
  using (exists (select 1 from public.departments d where d.id = department_id and d.business_id = public.my_business_id()));
create policy md_mgr on public.member_departments for all to authenticated
  using (exists (select 1 from public.departments d where d.id = department_id and public.is_manager(d.business_id)))
  with check (exists (select 1 from public.departments d where d.id = department_id and public.is_manager(d.business_id)));

create or replace function public.public_departments(p_slug text) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name) order by d.name), '[]'::jsonb)
  from public.departments d join public.businesses b on b.id = d.business_id where b.slug = lower(p_slug)
$$;
grant execute on function public.public_departments(text) to anon, authenticated;

create or replace function public.set_call_department(p_call_id uuid, p_dept uuid) returns boolean language plpgsql security definer set search_path = public as $$
begin
  update public.calls c set department_id = p_dept
   where c.id = p_call_id and c.status = 'waiting' and c.created_at > now() - interval '3 minutes'
     and exists (select 1 from public.departments d where d.id = p_dept and d.business_id = c.business_id);
  return found;
end $$;
grant execute on function public.set_call_department(uuid, uuid) to anon, authenticated;

-- ---------- Customer records and follow-ups ----------
create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  client_key text not null,
  name text, phone text, notes text,
  tags text[] not null default '{}',
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  call_count int not null default 0,
  unique (business_id, client_key)
);
create table if not exists public.follow_ups (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  call_id uuid references public.calls(id) on delete set null,
  text text not null check (char_length(text) between 1 and 500),
  due_at timestamptz,
  assigned_to uuid references auth.users(id) on delete set null,
  done boolean not null default false,
  done_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists follow_ups_biz_idx on public.follow_ups(business_id, done, due_at);
alter table public.customers enable row level security;
alter table public.follow_ups enable row level security;
drop policy if exists cust_sel on public.customers; drop policy if exists cust_upd on public.customers; drop policy if exists cust_del on public.customers;
create policy cust_sel on public.customers for select to authenticated using (business_id = public.my_business_id());
create policy cust_upd on public.customers for update to authenticated using (business_id = public.my_business_id()) with check (business_id = public.my_business_id());
create policy cust_del on public.customers for delete to authenticated using (public.is_manager(business_id) and public.mfa_ok());
drop policy if exists fu_all on public.follow_ups;
create policy fu_all on public.follow_ups for all to authenticated using (business_id = public.my_business_id()) with check (business_id = public.my_business_id());

create or replace function public.cust_from_call() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.client_key is not null then
    insert into public.customers (business_id, client_key, call_count) values (new.business_id, new.client_key, 1)
    on conflict (business_id, client_key) do update set last_seen = now(), call_count = public.customers.call_count + 1;
  end if;
  return new;
exception when others then return new;
end $$;
drop trigger if exists cust_call_ins on public.calls;
create trigger cust_call_ins after insert on public.calls for each row execute function public.cust_from_call();

create or replace function public.cust_from_msg() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.call_id is not null then
    update public.customers c set name = coalesce(c.name, nullif(new.name, '')), phone = coalesce(c.phone, nullif(new.phone, ''))
      from public.calls k where k.id = new.call_id and c.business_id = k.business_id and c.client_key = k.client_key;
  end if;
  return new;
exception when others then return new;
end $$;
drop trigger if exists cust_msg_ins on public.messages;
create trigger cust_msg_ins after insert on public.messages for each row execute function public.cust_from_msg();

-- What an agent sees about the caller on the line.
create or replace function public.caller_context(p_call_id uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare bid uuid := public.my_business_id(); k record; cu public.customers;
begin
  select * into k from public.calls where id = p_call_id and business_id = bid;
  if k.id is null then return null; end if;
  select * into cu from public.customers where business_id = bid and client_key = k.client_key;
  return jsonb_build_object(
    'customer', to_jsonb(cu) - 'client_key',
    'calls', coalesce((select jsonb_agg(x order by x.created_at desc) from (
        select c.id, c.created_at, c.status, c.duration_seconds, c.rating, c.notes, d.name as department
        from public.calls c left join public.departments d on d.id = c.department_id
        where c.business_id = bid and c.client_key = k.client_key and c.id <> p_call_id order by c.created_at desc limit 6) x), '[]'::jsonb),
    'follow_ups', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'text', f.text, 'due_at', f.due_at) order by f.created_at)
        from public.follow_ups f where f.customer_id = cu.id and not f.done), '[]'::jsonb));
end $$;
grant execute on function public.caller_context(uuid) to authenticated;

-- ---------- Audit log ----------
create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  business_id uuid, actor uuid, action text not null, entity text, entity_id text, detail jsonb,
  at timestamptz not null default now()
);
create index if not exists audit_biz_idx on public.audit_log(business_id, at desc);
alter table public.audit_log enable row level security;
drop policy if exists audit_sel on public.audit_log;
create policy audit_sel on public.audit_log for select to authenticated using (public.is_manager(business_id) and public.mfa_ok());

create or replace function public.audit_t() returns trigger language plpgsql security definer set search_path = public as $$
declare r jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
begin
  insert into public.audit_log (business_id, actor, action, entity, entity_id, detail)
  values (case when tg_table_name = 'businesses' then (r ->> 'id')::uuid else (r ->> 'business_id')::uuid end, auth.uid(), lower(tg_op), tg_table_name,
          coalesce(r ->> 'id', r ->> 'user_id', r ->> 'code'), r - 'config' - 'key_hash' - 'client_key');
  return null;
exception when others then return null;
end $$;
do $$ declare t text; begin
  foreach t in array array['members','departments','invites','customers','api_keys'] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists audit_%1$s on public.%1$s', t);
      execute format('create trigger audit_%1$s after insert or update or delete on public.%1$s for each row execute function public.audit_t()', t);
    end if;
  end loop;
  drop trigger if exists audit_businesses on public.businesses;
  create trigger audit_businesses after update on public.businesses for each row execute function public.audit_t();
  if to_regclass('public.integrations') is not null then
    drop trigger if exists audit_integrations on public.integrations;
    create trigger audit_integrations after insert or update or delete on public.integrations for each row execute function public.audit_t();
  end if;
end $$;

-- ---------- Call events (append-only) and usage ledger (billing audit trail) ----------
create table if not exists public.call_events (
  id bigint generated always as identity primary key,
  call_id uuid not null, business_id uuid not null, event text not null, at timestamptz not null default now()
);
create index if not exists call_events_call_idx on public.call_events(call_id, at);
create table if not exists public.usage_ledger (
  call_id uuid primary key, business_id uuid not null,
  connected_seconds int not null, billable_minutes int not null, plan text, month date not null,
  created_at timestamptz not null default now()
);
create index if not exists usage_ledger_biz_idx on public.usage_ledger(business_id, month);
alter table public.call_events enable row level security; alter table public.usage_ledger enable row level security;
drop policy if exists ce_sel on public.call_events; drop policy if exists ul_sel on public.usage_ledger;
create policy ce_sel on public.call_events for select to authenticated using (public.is_manager(business_id));
create policy ul_sel on public.usage_ledger for select to authenticated using (public.is_manager(business_id));
revoke update, delete on public.call_events from authenticated, anon;
revoke insert, update, delete on public.usage_ledger from authenticated, anon;

create or replace function public.ledger_t() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into public.call_events (call_id, business_id, event) values (new.id, new.business_id, 'waiting');
  elsif new.status is distinct from old.status then
    insert into public.call_events (call_id, business_id, event) values (new.id, new.business_id, new.status);
    if new.status = 'ended' and old.status = 'active' and new.duration_seconds is not null then
      insert into public.usage_ledger (call_id, business_id, connected_seconds, billable_minutes, plan, month)
      select new.id, new.business_id, new.duration_seconds, ceil(new.duration_seconds / 60.0)::int, b.plan,
             date_trunc('month', now() at time zone 'Africa/Lagos')::date
      from public.businesses b where b.id = new.business_id on conflict (call_id) do nothing;
    end if;
  end if;
  return new;
exception when others then return new;
end $$;
drop trigger if exists ledger_ins on public.calls; drop trigger if exists ledger_upd on public.calls;
create trigger ledger_ins after insert on public.calls for each row execute function public.ledger_t();
create trigger ledger_upd after update on public.calls for each row execute function public.ledger_t();
insert into public.usage_ledger (call_id, business_id, connected_seconds, billable_minutes, plan, month)
select c.id, c.business_id, c.duration_seconds, ceil(c.duration_seconds / 60.0)::int, b.plan, date_trunc('month', c.ended_at at time zone 'Africa/Lagos')::date
from public.calls c join public.businesses b on b.id = c.business_id
where c.status = 'ended' and c.answered_at is not null and c.duration_seconds is not null and c.ended_at is not null on conflict (call_id) do nothing;

create or replace function public.usage_summary() returns table(month date, calls bigint, seconds bigint, billable_minutes bigint)
language sql stable security definer set search_path = public as $$
  select month, count(*), sum(connected_seconds)::bigint, sum(billable_minutes)::bigint from public.usage_ledger
  where business_id = public.my_business_id() and public.is_manager(public.my_business_id()) group by month order by month desc limit 12
$$;
grant execute on function public.usage_summary() to authenticated;

-- ---------- API keys ----------
create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  prefix text not null, key_hash text not null unique,
  revoked boolean not null default false, last_used_at timestamptz, created_at timestamptz not null default now()
);
alter table public.api_keys enable row level security;
drop policy if exists key_sel on public.api_keys; drop policy if exists key_upd on public.api_keys;
create policy key_sel on public.api_keys for select to authenticated using (public.is_manager(business_id) and public.mfa_ok());
create policy key_upd on public.api_keys for update to authenticated using (public.is_manager(business_id) and public.mfa_ok()) with check (public.is_manager(business_id));
create or replace function public.create_api_key(p_name text) returns text language plpgsql security definer set search_path = public, extensions as $$
declare bid uuid := public.my_business_id(); k text;
begin
  if bid is null or not public.is_manager(bid) or not public.mfa_ok() then raise exception 'Not allowed.'; end if;
  if (select count(*) from public.api_keys where business_id = bid and not revoked) >= 5 then raise exception 'You can have up to 5 active keys.'; end if;
  k := 'fck_' || encode(gen_random_bytes(24), 'hex');
  insert into public.api_keys (business_id, name, prefix, key_hash) values (bid, left(p_name, 60), left(k, 10), encode(digest(k, 'sha256'), 'hex'));
  return k;
end $$;
grant execute on function public.create_api_key(text) to authenticated;

-- ---------- Data export and deletion (data-subject requests) ----------
create or replace function public.export_business_data() returns jsonb language plpgsql security definer set search_path = public as $$
declare bid uuid := public.my_business_id(); out jsonb;
begin
  if bid is null or not public.is_manager(bid) or not public.mfa_ok() then raise exception 'Not allowed.'; end if;
  select jsonb_build_object(
    'exported_at', now(),
    'business', (select to_jsonb(b) from public.businesses b where b.id = bid),
    'members', (select coalesce(jsonb_agg(jsonb_build_object('user_id', user_id, 'role', role, 'display_name', display_name)), '[]') from public.members where business_id = bid),
    'departments', (select coalesce(jsonb_agg(to_jsonb(d)), '[]') from public.departments d where business_id = bid),
    'customers', (select coalesce(jsonb_agg(to_jsonb(c) - 'client_key'), '[]') from public.customers c where business_id = bid),
    'calls', (select coalesce(jsonb_agg(to_jsonb(c) - 'client_key' - 'recording_path' || jsonb_build_object('recorded', c.recording_path is not null)), '[]') from public.calls c where business_id = bid),
    'messages', (select coalesce(jsonb_agg(to_jsonb(m) - 'voice_path' || jsonb_build_object('has_voice', m.voice_path is not null)), '[]') from public.messages m where business_id = bid),
    'follow_ups', (select coalesce(jsonb_agg(to_jsonb(f)), '[]') from public.follow_ups f where business_id = bid),
    'usage_ledger', (select coalesce(jsonb_agg(to_jsonb(u)), '[]') from public.usage_ledger u where business_id = bid)
  ) into out;
  insert into public.audit_log (business_id, actor, action, entity) values (bid, auth.uid(), 'export', 'business_data');
  return out;
end $$;
grant execute on function public.export_business_data() to authenticated;

create or replace function public.delete_caller_data(p_client_key text) returns jsonb language plpgsql security definer set search_path = public as $$
declare bid uuid := public.my_business_id(); files jsonb; nc int; nm int; ncu int; ids uuid[];
begin
  if bid is null or not public.is_manager(bid) or not public.mfa_ok() then raise exception 'Not allowed.'; end if;
  select coalesce(array_agg(id), '{}') into ids from public.calls where business_id = bid and client_key = p_client_key;
  select coalesce(jsonb_agg(jsonb_build_object('bucket', b, 'path', p)), '[]') into files from (
    select 'recordings' as b, recording_path as p from public.calls where id = any(ids) and recording_path is not null
    union all select 'voicemails', voice_path from public.messages where call_id = any(ids) and voice_path is not null) x;
  delete from public.messages where business_id = bid and call_id = any(ids); get diagnostics nm = row_count;
  delete from public.calls where id = any(ids); get diagnostics nc = row_count;
  delete from public.customers where business_id = bid and client_key = p_client_key; get diagnostics ncu = row_count;
  insert into public.audit_log (business_id, actor, action, entity, detail) values (bid, auth.uid(), 'delete_caller_data', 'customer', jsonb_build_object('calls', nc, 'messages', nm, 'customers', ncu));
  return jsonb_build_object('calls', nc, 'messages', nm, 'customers', ncu, 'files', files);
end $$;
grant execute on function public.delete_caller_data(text) to authenticated;
notify pgrst, 'reload schema';
