-- freecall.ng: complete database setup for a NEW Supabase project (schema + 002 + 003 + 004).
-- Paste all of this into SQL Editor > New query and click Run. Safe to run again.

-- ================= schema.sql =================
-- freecall.ng database schema. Run once in Supabase: SQL Editor > New query > paste > Run.
-- Safe to re-run: uses "if not exists" and "create or replace" where possible.

create extension if not exists pgcrypto;

-- ---------- Tables ----------
create table if not exists public.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 80),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{2,39}$'),
  greeting text not null default 'Welcome! An agent will answer shortly.',
  timezone text not null default 'Africa/Lagos',
  always_open boolean not null default true,
  open_time text not null default '08:00',
  close_time text not null default '20:00',
  open_days int[] not null default '{1,2,3,4,5,6}',   -- 0 = Sunday ... 6 = Saturday
  recording_enabled boolean not null default true,
  plan text not null default 'free',
  created_at timestamptz not null default now()
);

create table if not exists public.members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  business_id uuid not null references public.businesses(id) on delete cascade,
  role text not null default 'agent' check (role in ('owner','admin','agent')),
  display_name text not null default 'Agent',
  created_at timestamptz not null default now()
);
create index if not exists members_business_idx on public.members(business_id);

create table if not exists public.invites (
  code text primary key default substr(md5(random()::text || clock_timestamp()::text), 1, 8),
  business_id uuid not null references public.businesses(id) on delete cascade,
  role text not null default 'agent' check (role in ('admin','agent')),
  used_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create table if not exists public.calls (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  status text not null default 'waiting' check (status in ('waiting','active','ended','abandoned')),
  source text,
  referrer text,
  client_key text,
  consent_recording boolean not null default false,
  agent_id uuid references auth.users(id),
  created_at timestamptz not null default now(),
  answered_at timestamptz,
  ended_at timestamptz,
  wait_seconds int,
  duration_seconds int,
  rating int check (rating between 1 and 5),
  recording_path text,
  notes text
);
create index if not exists calls_business_created_idx on public.calls(business_id, created_at desc);

-- Heartbeat table: not published to Realtime, so frequent updates cost nothing.
create table if not exists public.call_live (
  call_id uuid primary key references public.calls(id) on delete cascade,
  last_seen timestamptz not null default now()
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  call_id uuid references public.calls(id) on delete set null,
  kind text not null check (kind in ('voicemail','callback')),
  name text,
  phone text,
  body text,
  voice_path text,
  status text not null default 'new' check (status in ('new','done')),
  created_at timestamptz not null default now()
);
create index if not exists messages_business_idx on public.messages(business_id, created_at desc);

-- ---------- Helper functions ----------
create or replace function public.my_business_id() returns uuid
language sql stable security definer set search_path = public as $$
  select business_id from public.members where user_id = auth.uid()
$$;

create or replace function public.is_manager(b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.members
                 where user_id = auth.uid() and business_id = b and role in ('owner','admin'))
$$;

-- ---------- Row Level Security ----------
alter table public.businesses enable row level security;
alter table public.members enable row level security;
alter table public.invites enable row level security;
alter table public.calls enable row level security;
alter table public.call_live enable row level security;
alter table public.messages enable row level security;

drop policy if exists biz_select on public.businesses;
create policy biz_select on public.businesses for select to authenticated using (id = public.my_business_id());
drop policy if exists biz_update on public.businesses;
create policy biz_update on public.businesses for update to authenticated
  using (public.is_manager(id)) with check (public.is_manager(id));

drop policy if exists members_select on public.members;
create policy members_select on public.members for select to authenticated using (business_id = public.my_business_id());

drop policy if exists invites_select on public.invites;
create policy invites_select on public.invites for select to authenticated using (public.is_manager(business_id));

drop policy if exists calls_select on public.calls;
create policy calls_select on public.calls for select to authenticated using (business_id = public.my_business_id());
drop policy if exists calls_update on public.calls;
create policy calls_update on public.calls for update to authenticated
  using (business_id = public.my_business_id()) with check (business_id = public.my_business_id());

drop policy if exists messages_select on public.messages;
create policy messages_select on public.messages for select to authenticated using (business_id = public.my_business_id());
drop policy if exists messages_update on public.messages;
create policy messages_update on public.messages for update to authenticated
  using (business_id = public.my_business_id()) with check (business_id = public.my_business_id());

-- call_live has no policies on purpose: only the functions below touch it.

-- ---------- Business and team functions ----------
create or replace function public.create_business(p_name text, p_slug text) returns uuid
language plpgsql security definer set search_path = public as $$
declare bid uuid; slug_clean text := lower(trim(p_slug));
begin
  if auth.uid() is null then raise exception 'Please sign in first.'; end if;
  if exists (select 1 from public.members where user_id = auth.uid()) then
    raise exception 'You already belong to a business.';
  end if;
  if slug_clean in ('app','api','call','login','admin','www','help','status','privacy','terms','about','contact','security','acceptable-use','widget','config','index','static','assets','support','billing','pricing','blog','docs') then
    raise exception 'That link name is reserved. Please choose another.';
  end if;
  if slug_clean !~ '^[a-z0-9][a-z0-9-]{2,39}$' then
    raise exception 'Link name must be 3 to 40 letters, numbers or dashes.';
  end if;
  if exists (select 1 from public.businesses where slug = slug_clean) then
    raise exception 'That link name is taken. Please choose another.';
  end if;
  insert into public.businesses(name, slug) values (trim(p_name), slug_clean) returning id into bid;
  insert into public.members(user_id, business_id, role, display_name)
    values (auth.uid(), bid, 'owner',
            coalesce(nullif(split_part((select email from auth.users where id = auth.uid()), '@', 1), ''), 'Owner'));
  return bid;
end $$;

create or replace function public.join_business(p_code text, p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare inv public.invites%rowtype;
begin
  if auth.uid() is null then raise exception 'Please sign in first.'; end if;
  if exists (select 1 from public.members where user_id = auth.uid()) then
    raise exception 'You already belong to a business.';
  end if;
  select * into inv from public.invites where code = lower(trim(p_code)) and used_by is null;
  if not found then raise exception 'That invite code is not valid or was already used.'; end if;
  insert into public.members(user_id, business_id, role, display_name)
    values (auth.uid(), inv.business_id, inv.role, coalesce(nullif(trim(p_name), ''), 'Agent'));
  update public.invites set used_by = auth.uid() where code = inv.code;
  return inv.business_id;
end $$;

create or replace function public.create_invite(p_role text) returns text
language plpgsql security definer set search_path = public as $$
declare bid uuid := public.my_business_id(); c text;
begin
  if bid is null or not public.is_manager(bid) then raise exception 'Only owners and admins can invite people.'; end if;
  if p_role not in ('admin','agent') then raise exception 'Role must be admin or agent.'; end if;
  insert into public.invites(business_id, role) values (bid, p_role) returning code into c;
  return c;
end $$;

create or replace function public.remove_member(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare bid uuid := public.my_business_id();
begin
  if bid is null or not public.is_manager(bid) then raise exception 'Only owners and admins can remove people.'; end if;
  delete from public.members where user_id = p_user and business_id = bid and role <> 'owner' and user_id <> auth.uid();
end $$;

-- ---------- Public (caller-facing) functions ----------
create or replace function public.public_business(p_slug text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', id, 'name', name, 'slug', slug, 'greeting', greeting, 'timezone', timezone,
    'always_open', always_open, 'open_time', open_time, 'close_time', close_time,
    'open_days', open_days, 'recording_enabled', recording_enabled)
  from public.businesses where slug = lower(trim(p_slug))
$$;

create or replace function public.start_call(p_slug text, p_source text, p_referrer text, p_consent boolean, p_client_key text)
returns uuid language plpgsql security definer set search_path = public as $$
declare b public.businesses%rowtype; cid uuid;
begin
  select * into b from public.businesses where slug = lower(trim(p_slug));
  if not found then raise exception 'This call line does not exist.'; end if;
  if p_client_key is not null and (
      select count(*) from public.calls
      where client_key = p_client_key and created_at > now() - interval '10 minutes') >= 6 then
    raise exception 'Too many call attempts. Please wait a few minutes and try again.';
  end if;
  if (select count(*) from public.calls where business_id = b.id and status = 'waiting') >= 25 then
    raise exception 'The line is very busy right now. Please leave a message instead.';
  end if;
  insert into public.calls(business_id, source, referrer, client_key, consent_recording)
    values (b.id, left(p_source, 80), left(p_referrer, 200), left(p_client_key, 64), coalesce(p_consent, false) and b.recording_enabled)
    returning id into cid;
  insert into public.call_live(call_id) values (cid);
  return cid;
end $$;

-- Caller polls this. Also acts as the heartbeat.
create or replace function public.call_info(p_call_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c public.calls%rowtype; pos int; agent text;
begin
  select * into c from public.calls where id = p_call_id;
  if not found then return null; end if;
  insert into public.call_live(call_id, last_seen) values (p_call_id, now())
    on conflict (call_id) do update set last_seen = now();
  if c.status = 'waiting' then
    select count(*) + 1 into pos from public.calls w
      where w.business_id = c.business_id and w.status = 'waiting' and w.created_at < c.created_at
        and exists (select 1 from public.call_live l where l.call_id = w.id and l.last_seen > now() - interval '25 seconds');
  end if;
  if c.agent_id is not null then
    select display_name into agent from public.members where user_id = c.agent_id;
  end if;
  return jsonb_build_object('status', c.status, 'position', pos, 'agent', agent);
end $$;

create or replace function public.end_call(p_call_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.calls set
    status = case when status = 'waiting' then 'abandoned' else 'ended' end,
    ended_at = now(),
    duration_seconds = case when status = 'active' then greatest(0, extract(epoch from (now() - answered_at))::int) else null end
  where id = p_call_id and status in ('waiting','active');
end $$;

create or replace function public.rate_call(p_call_id uuid, p_rating int) returns void
language sql security definer set search_path = public as $$
  update public.calls set rating = p_rating
  where id = p_call_id and rating is null and p_rating between 1 and 5 and answered_at is not null
$$;

create or replace function public.leave_message(p_slug text, p_call_id uuid, p_kind text, p_name text, p_phone text, p_body text, p_voice_path text)
returns void language plpgsql security definer set search_path = public as $$
declare b public.businesses%rowtype;
begin
  select * into b from public.businesses where slug = lower(trim(p_slug));
  if not found then raise exception 'This call line does not exist.'; end if;
  if p_kind not in ('voicemail','callback') then raise exception 'Invalid message type.'; end if;
  if (select count(*) from public.messages where business_id = b.id and created_at > now() - interval '1 hour') >= 100 then
    raise exception 'This inbox is full for now. Please try again later.';
  end if;
  insert into public.messages(business_id, call_id, kind, name, phone, body, voice_path)
    values (b.id, p_call_id, p_kind, left(p_name, 80), left(p_phone, 30), left(p_body, 1000),
            case when p_voice_path like b.id::text || '/%' then p_voice_path else null end);
end $$;

-- ---------- Agent functions ----------
create or replace function public.waiting_calls() returns table(id uuid, created_at timestamptz, source text, consent_recording boolean)
language plpgsql security definer set search_path = public as $$
declare bid uuid := public.my_business_id();
begin
  if bid is null then return; end if;
  -- tidy up calls whose caller disappeared
  update public.calls c set status = 'abandoned', ended_at = now()
    where c.business_id = bid and c.status = 'waiting'
      and not exists (select 1 from public.call_live l where l.call_id = c.id and l.last_seen > now() - interval '25 seconds');
  update public.calls c set status = 'ended', ended_at = now(),
      duration_seconds = greatest(0, extract(epoch from (now() - c.answered_at))::int)
    where c.business_id = bid and c.status = 'active'
      and not exists (select 1 from public.call_live l where l.call_id = c.id and l.last_seen > now() - interval '90 seconds');
  return query select c.id, c.created_at, c.source, c.consent_recording
    from public.calls c where c.business_id = bid and c.status = 'waiting' order by c.created_at;
end $$;

create or replace function public.claim_call(p_call_id uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare bid uuid := public.my_business_id(); n int;
begin
  if bid is null then return false; end if;
  update public.calls set status = 'active', agent_id = auth.uid(), answered_at = now(),
         wait_seconds = greatest(0, extract(epoch from (now() - created_at))::int)
    where id = p_call_id and business_id = bid and status = 'waiting';
  get diagnostics n = row_count;
  return n = 1;
end $$;

-- ---------- Permissions ----------
revoke all on function public.create_business(text,text) from public, anon;
revoke all on function public.join_business(text,text) from public, anon;
revoke all on function public.create_invite(text) from public, anon;
revoke all on function public.remove_member(uuid) from public, anon;
revoke all on function public.waiting_calls() from public, anon;
revoke all on function public.claim_call(uuid) from public, anon;
grant execute on function public.create_business(text,text) to authenticated;
grant execute on function public.join_business(text,text) to authenticated;
grant execute on function public.create_invite(text) to authenticated;
grant execute on function public.remove_member(uuid) to authenticated;
grant execute on function public.waiting_calls() to authenticated;
grant execute on function public.claim_call(uuid) to authenticated;
grant execute on function public.public_business(text) to anon, authenticated;
grant execute on function public.start_call(text,text,text,boolean,text) to anon, authenticated;
grant execute on function public.call_info(uuid) to anon, authenticated;
grant execute on function public.end_call(uuid) to anon, authenticated;
grant execute on function public.rate_call(uuid,int) to anon, authenticated;
grant execute on function public.leave_message(text,uuid,text,text,text,text,text) to anon, authenticated;
grant execute on function public.my_business_id() to authenticated;
grant execute on function public.is_manager(uuid) to authenticated;

-- ---------- Realtime (instant alerts for agents) ----------
do $$ begin
  begin alter publication supabase_realtime add table public.calls; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.messages; exception when duplicate_object then null; end;
end $$;

-- ---------- Storage (recordings and voice messages) ----------
insert into storage.buckets (id, name, public) values ('recordings', 'recordings', false) on conflict (id) do nothing;
insert into storage.buckets (id, name, public) values ('voicemails', 'voicemails', false) on conflict (id) do nothing;

drop policy if exists rec_insert on storage.objects;
create policy rec_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'recordings' and (storage.foldername(name))[1] = public.my_business_id()::text);
drop policy if exists rec_select on storage.objects;
create policy rec_select on storage.objects for select to authenticated
  using (bucket_id = 'recordings' and (storage.foldername(name))[1] = public.my_business_id()::text
         and public.is_manager(public.my_business_id()));
drop policy if exists rec_delete on storage.objects;
create policy rec_delete on storage.objects for delete to authenticated
  using (bucket_id = 'recordings' and (storage.foldername(name))[1] = public.my_business_id()::text
         and public.is_manager(public.my_business_id()));

-- Lets anonymous visitors prove a business exists without reading the businesses table.
create or replace function public.business_exists(p_id text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.businesses b where b.id::text = p_id) $$;
grant execute on function public.business_exists(text) to anon, authenticated;

drop policy if exists vm_insert on storage.objects;
create policy vm_insert on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'voicemails' and public.business_exists((storage.foldername(name))[1]));
drop policy if exists vm_select on storage.objects;
create policy vm_select on storage.objects for select to authenticated
  using (bucket_id = 'voicemails' and (storage.foldername(name))[1] = public.my_business_id()::text);
drop policy if exists vm_delete on storage.objects;
create policy vm_delete on storage.objects for delete to authenticated
  using (bucket_id = 'voicemails' and (storage.foldername(name))[1] = public.my_business_id()::text
         and public.is_manager(public.my_business_id()));

-- ================= 002_admin_and_auth.sql =================
-- freecall.ng migration 002: platform admin, platform settings, plans, suspend, profile update.
-- Run AFTER schema.sql (new installs: schema.sql, then this file). Safe to run more than once.

-- ---------- New columns and tables ----------
alter table public.businesses add column if not exists suspended boolean not null default false;
alter table public.businesses add column if not exists admin_note text;

create table if not exists public.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.platform_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
insert into public.platform_settings(key, value) values ('announcement', '""'::jsonb) on conflict (key) do nothing;
insert into public.platform_settings(key, value) values ('signups_open', 'true'::jsonb) on conflict (key) do nothing;

create table if not exists public.plans (
  code text primary key,
  name text not null,
  price_usd numeric(8,2) not null default 0,
  max_agents int,            -- null = unlimited
  included_minutes int,      -- null = unlimited
  retention_days int,        -- null = unlimited
  sort int not null default 0
);
insert into public.plans(code, name, price_usd, max_agents, included_minutes, retention_days, sort) values
  ('free', 'Free', 0, 1, 500, 7, 1),
  ('starter', 'Starter', 5, 3, 3000, 30, 2),
  ('growth', 'Growth', 15, 10, 15000, 90, 3),
  ('business', 'Business', 39, 30, 60000, 365, 4),
  ('enterprise', 'Enterprise', 149, null, null, null, 5)
on conflict (code) do nothing;

create table if not exists public.admin_log (
  id bigint generated always as identity primary key,
  admin_id uuid,
  admin_email text,
  action text not null,
  target text,
  detail jsonb,
  at timestamptz not null default now()
);

-- Locked down: no policies, so only the functions below can touch these tables.
alter table public.platform_admins enable row level security;
alter table public.platform_settings enable row level security;
alter table public.plans enable row level security;
alter table public.admin_log enable row level security;

-- ---------- Admin helpers ----------
create or replace function public.is_platform_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.platform_admins where user_id = auth.uid())
$$;

create or replace function public.require_admin() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_platform_admin() then
    raise exception 'Admins only.';
  end if;
end $$;

create or replace function public.admin_audit(p_action text, p_target text, p_detail jsonb default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.admin_log(admin_id, admin_email, action, target, detail)
  values (auth.uid(), (select email from auth.users where id = auth.uid()), p_action, p_target, p_detail);
end $$;

-- ---------- Public settings (announcement banner, signups switch) ----------
create or replace function public.public_settings() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'announcement', coalesce((select value #>> '{}' from public.platform_settings where key = 'announcement'), ''),
    'signups_open', coalesce((select (value #>> '{}')::boolean from public.platform_settings where key = 'signups_open'), true))
$$;

-- ---------- Updated existing functions ----------
create or replace function public.public_business(p_slug text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', id, 'name', name, 'slug', slug, 'greeting', greeting, 'timezone', timezone,
    'always_open', always_open, 'open_time', open_time, 'close_time', close_time,
    'open_days', open_days, 'recording_enabled', recording_enabled, 'suspended', suspended)
  from public.businesses where slug = lower(trim(p_slug))
$$;

create or replace function public.create_business(p_name text, p_slug text) returns uuid
language plpgsql security definer set search_path = public as $$
declare bid uuid; slug_clean text := lower(trim(p_slug));
begin
  if auth.uid() is null then raise exception 'Please sign in first.'; end if;
  if coalesce((select (value #>> '{}')::boolean from public.platform_settings where key = 'signups_open'), true) = false then
    raise exception 'New businesses cannot be created right now. Please try again later.';
  end if;
  if exists (select 1 from public.members where user_id = auth.uid()) then
    raise exception 'You already belong to a business.';
  end if;
  if slug_clean in ('app','api','call','login','admin','www','help','status','privacy','terms','about','contact','security','acceptable-use','widget','config','index','static','assets','support','billing','pricing','blog','docs') then
    raise exception 'That link name is reserved. Please choose another.';
  end if;
  if slug_clean !~ '^[a-z0-9][a-z0-9-]{2,39}$' then
    raise exception 'Link name must be 3 to 40 letters, numbers or dashes.';
  end if;
  if exists (select 1 from public.businesses where slug = slug_clean) then
    raise exception 'That link name is taken. Please choose another.';
  end if;
  insert into public.businesses(name, slug) values (trim(p_name), slug_clean) returning id into bid;
  insert into public.members(user_id, business_id, role, display_name)
    values (auth.uid(), bid, 'owner',
            coalesce(nullif(split_part((select email from auth.users where id = auth.uid()), '@', 1), ''), 'Owner'));
  return bid;
end $$;

create or replace function public.start_call(p_slug text, p_source text, p_referrer text, p_consent boolean, p_client_key text)
returns uuid language plpgsql security definer set search_path = public as $$
declare b public.businesses%rowtype; cid uuid;
begin
  select * into b from public.businesses where slug = lower(trim(p_slug));
  if not found then raise exception 'This call line does not exist.'; end if;
  if b.suspended then raise exception 'This call line is temporarily unavailable.'; end if;
  if p_client_key is not null and (
      select count(*) from public.calls
      where client_key = p_client_key and created_at > now() - interval '10 minutes') >= 6 then
    raise exception 'Too many call attempts. Please wait a few minutes and try again.';
  end if;
  if (select count(*) from public.calls where business_id = b.id and status = 'waiting') >= 25 then
    raise exception 'The line is very busy right now. Please leave a message instead.';
  end if;
  insert into public.calls(business_id, source, referrer, client_key, consent_recording)
    values (b.id, left(p_source, 80), left(p_referrer, 200), left(p_client_key, 64), coalesce(p_consent, false) and b.recording_enabled)
    returning id into cid;
  insert into public.call_live(call_id) values (cid);
  return cid;
end $$;

-- ---------- Profile ----------
create or replace function public.update_profile(p_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Please sign in first.'; end if;
  if char_length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Enter a name of at least 2 letters.'; end if;
  update public.members set display_name = left(trim(p_name), 60) where user_id = auth.uid();
end $$;

-- ---------- Admin: overview ----------
create or replace function public.admin_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  perform public.require_admin();
  select jsonb_build_object(
    'businesses', (select count(*) from public.businesses),
    'users', (select count(*) from auth.users),
    'suspended', (select count(*) from public.businesses where suspended),
    'new_businesses_7d', (select count(*) from public.businesses where created_at > now() - interval '7 days'),
    'active_businesses_30d', (select count(distinct business_id) from public.calls where created_at > now() - interval '30 days'),
    'calls_7d', (select count(*) from public.calls where created_at > now() - interval '7 days'),
    'calls_30d', (select count(*) from public.calls where created_at > now() - interval '30 days'),
    'answered_30d', (select count(*) from public.calls where created_at > now() - interval '30 days' and answered_at is not null),
    'minutes_30d', (select coalesce(round(sum(duration_seconds) / 60.0), 0) from public.calls where created_at > now() - interval '30 days'),
    'messages_30d', (select count(*) from public.messages where created_at > now() - interval '30 days'),
    'by_plan', (select coalesce(jsonb_object_agg(plan, n), '{}'::jsonb) from (select plan, count(*) n from public.businesses group by plan) p),
    'daily', (select coalesce(jsonb_agg(jsonb_build_object('day', d::date, 'calls', coalesce(c.n, 0), 'answered', coalesce(c.a, 0)) order by d), '[]'::jsonb)
              from generate_series(current_date - 13, current_date, interval '1 day') d
              left join (select created_at::date as dd, count(*) n, count(*) filter (where answered_at is not null) a
                         from public.calls where created_at >= current_date - 13 group by 1) c on c.dd = d::date)
  ) into r;
  return r;
end $$;

-- ---------- Admin: businesses ----------
create or replace function public.admin_businesses(p_search text default '', p_limit int default 50, p_offset int default 0) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb; s text := trim(coalesce(p_search, ''));
begin
  perform public.require_admin();
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) into r from (
    select b.id, b.name, b.slug, b.plan, b.suspended, b.created_at, b.admin_note,
      (select u.email from public.members m join auth.users u on u.id = m.user_id where m.business_id = b.id and m.role = 'owner' limit 1) as owner_email,
      (select count(*) from public.members m where m.business_id = b.id) as members,
      (select count(*) from public.calls c where c.business_id = b.id and c.created_at > now() - interval '30 days') as calls_30d,
      (select coalesce(round(sum(c.duration_seconds) / 60.0, 1), 0) from public.calls c where c.business_id = b.id and c.created_at > now() - interval '30 days') as minutes_30d,
      (select max(c.created_at) from public.calls c where c.business_id = b.id) as last_call
    from public.businesses b
    where s = '' or b.name ilike '%' || s || '%' or b.slug ilike '%' || s || '%'
       or exists (select 1 from public.members m join auth.users u on u.id = m.user_id where m.business_id = b.id and u.email ilike '%' || s || '%')
    order by b.created_at desc
    limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)
  ) x;
  return r;
end $$;

create or replace function public.admin_business_detail(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  perform public.require_admin();
  select jsonb_build_object(
    'business', (select to_jsonb(b) from public.businesses b where b.id = p_id),
    'members', (select coalesce(jsonb_agg(jsonb_build_object('user_id', m.user_id, 'email', u.email, 'role', m.role, 'name', m.display_name,
                  'last_sign_in_at', u.last_sign_in_at, 'banned', coalesce(u.banned_until > now(), false)) order by m.created_at), '[]'::jsonb)
                from public.members m join auth.users u on u.id = m.user_id where m.business_id = p_id),
    'open_invites', (select count(*) from public.invites where business_id = p_id and used_by is null),
    'calls_total', (select count(*) from public.calls where business_id = p_id),
    'calls_30d', (select count(*) from public.calls where business_id = p_id and created_at > now() - interval '30 days'),
    'answered_30d', (select count(*) from public.calls where business_id = p_id and created_at > now() - interval '30 days' and answered_at is not null),
    'recordings', (select count(*) from public.calls where business_id = p_id and recording_path is not null),
    'messages_new', (select count(*) from public.messages where business_id = p_id and status = 'new'),
    'recent_calls', (select coalesce(jsonb_agg(to_jsonb(c)), '[]'::jsonb) from (
        select id, created_at, status, source, wait_seconds, duration_seconds, rating
        from public.calls where business_id = p_id order by created_at desc limit 15) c)
  ) into r;
  return r;
end $$;

create or replace function public.admin_set_business(p_id uuid, p_plan text, p_suspended boolean, p_note text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  if not exists (select 1 from public.plans where code = p_plan) then raise exception 'Unknown plan.'; end if;
  update public.businesses set plan = p_plan, suspended = coalesce(p_suspended, false), admin_note = left(p_note, 1000) where id = p_id;
  perform public.admin_audit('set_business', p_id::text, jsonb_build_object('plan', p_plan, 'suspended', p_suspended));
end $$;

create or replace function public.admin_delete_business(p_id uuid, p_confirm_slug text) returns void
language plpgsql security definer set search_path = public as $$
declare s text;
begin
  perform public.require_admin();
  select slug into s from public.businesses where id = p_id;
  if s is null then raise exception 'Business not found.'; end if;
  if lower(trim(p_confirm_slug)) <> s then raise exception 'Type the business link name exactly to confirm.'; end if;
  delete from public.businesses where id = p_id;
  perform public.admin_audit('delete_business', p_id::text, jsonb_build_object('slug', s));
end $$;

create or replace function public.admin_remove_member(p_business uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  delete from public.members where business_id = p_business and user_id = p_user;
  perform public.admin_audit('remove_member', p_user::text, jsonb_build_object('business', p_business));
end $$;

-- ---------- Admin: users ----------
create or replace function public.admin_users(p_search text default '', p_limit int default 50, p_offset int default 0) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb; s text := trim(coalesce(p_search, ''));
begin
  perform public.require_admin();
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) into r from (
    select u.id as user_id, u.email, u.created_at, u.last_sign_in_at, u.email_confirmed_at,
           coalesce(u.banned_until > now(), false) as banned,
           m.role, m.display_name, b.name as business_name, b.slug,
           exists (select 1 from public.platform_admins a where a.user_id = u.id) as is_admin
    from auth.users u
    left join public.members m on m.user_id = u.id
    left join public.businesses b on b.id = m.business_id
    where s = '' or u.email ilike '%' || s || '%' or b.name ilike '%' || s || '%' or b.slug ilike '%' || s || '%'
    order by u.created_at desc
    limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)
  ) x;
  return r;
end $$;

create or replace function public.admin_set_user_ban(p_user uuid, p_ban boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  if p_user = auth.uid() then raise exception 'You cannot block yourself.'; end if;
  if exists (select 1 from public.platform_admins where user_id = p_user) then raise exception 'Remove admin access first.'; end if;
  update auth.users set banned_until = case when p_ban then now() + interval '100 years' else null end where id = p_user;
  perform public.admin_audit(case when p_ban then 'block_user' else 'unblock_user' end, p_user::text, null);
end $$;

create or replace function public.admin_delete_user(p_user uuid, p_confirm_email text) returns void
language plpgsql security definer set search_path = public as $$
declare e text;
begin
  perform public.require_admin();
  if p_user = auth.uid() then raise exception 'You cannot delete yourself.'; end if;
  if exists (select 1 from public.platform_admins where user_id = p_user) then raise exception 'Remove admin access first.'; end if;
  select email into e from auth.users where id = p_user;
  if e is null then raise exception 'User not found.'; end if;
  if lower(trim(p_confirm_email)) <> lower(e) then raise exception 'Type the email address exactly to confirm.'; end if;
  delete from auth.users where id = p_user;
  perform public.admin_audit('delete_user', e, null);
end $$;

create or replace function public.admin_grant(p_email text, p_make boolean) returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid;
begin
  perform public.require_admin();
  select id into uid from auth.users where lower(email) = lower(trim(p_email));
  if uid is null then raise exception 'No account with that email. They must sign up first.'; end if;
  if p_make then
    insert into public.platform_admins(user_id) values (uid) on conflict do nothing;
  else
    if (select count(*) from public.platform_admins) <= 1 then raise exception 'You cannot remove the last admin.'; end if;
    delete from public.platform_admins where user_id = uid;
  end if;
  perform public.admin_audit(case when p_make then 'grant_admin' else 'revoke_admin' end, lower(trim(p_email)), null);
end $$;

create or replace function public.admin_admins() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_admin();
  return (select coalesce(jsonb_agg(jsonb_build_object('user_id', a.user_id, 'email', u.email, 'since', a.created_at) order by a.created_at), '[]'::jsonb)
          from public.platform_admins a join auth.users u on u.id = a.user_id);
end $$;

-- ---------- Admin: settings, plans, log ----------
create or replace function public.admin_set_setting(p_key text, p_value jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  if p_key not in ('announcement', 'signups_open') then raise exception 'Unknown setting.'; end if;
  insert into public.platform_settings(key, value, updated_at) values (p_key, p_value, now())
    on conflict (key) do update set value = excluded.value, updated_at = now();
  perform public.admin_audit('set_setting', p_key, p_value);
end $$;

create or replace function public.admin_plans() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_admin();
  return (select coalesce(jsonb_agg(to_jsonb(p) order by p.sort), '[]'::jsonb) from public.plans p);
end $$;

create or replace function public.admin_save_plan(p_code text, p_name text, p_price numeric, p_agents int, p_minutes int, p_retention int, p_sort int) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  if p_code !~ '^[a-z0-9_-]{2,20}$' then raise exception 'Plan code must be 2 to 20 lowercase letters, numbers, dashes or underscores.'; end if;
  insert into public.plans(code, name, price_usd, max_agents, included_minutes, retention_days, sort)
    values (p_code, left(p_name, 40), greatest(p_price, 0), p_agents, p_minutes, p_retention, coalesce(p_sort, 0))
    on conflict (code) do update set name = excluded.name, price_usd = excluded.price_usd, max_agents = excluded.max_agents,
      included_minutes = excluded.included_minutes, retention_days = excluded.retention_days, sort = excluded.sort;
  perform public.admin_audit('save_plan', p_code, null);
end $$;

create or replace function public.admin_log_list(p_limit int default 100) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_admin();
  return (select coalesce(jsonb_agg(to_jsonb(l) order by l.at desc), '[]'::jsonb)
          from (select at, admin_email, action, target, detail from public.admin_log order by at desc limit least(greatest(p_limit, 1), 500)) l);
end $$;

-- ---------- Permissions ----------
do $$
declare f text;
begin
  foreach f in array array[
    'require_admin()', 'admin_audit(text,text,jsonb)', 'admin_overview()', 'admin_businesses(text,int,int)',
    'admin_business_detail(uuid)', 'admin_set_business(uuid,text,boolean,text)', 'admin_delete_business(uuid,text)',
    'admin_remove_member(uuid,uuid)', 'admin_users(text,int,int)', 'admin_set_user_ban(uuid,boolean)',
    'admin_delete_user(uuid,text)', 'admin_grant(text,boolean)', 'admin_admins()', 'admin_set_setting(text,jsonb)',
    'admin_plans()', 'admin_save_plan(text,text,numeric,int,int,int,int)', 'admin_log_list(int)', 'update_profile(text)']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
revoke all on function public.admin_audit(text,text,jsonb) from authenticated;
grant execute on function public.is_platform_admin() to authenticated;
grant execute on function public.public_settings() to anon, authenticated;
grant execute on function public.public_business(text) to anon, authenticated;
grant execute on function public.start_call(text,text,text,boolean,text) to anon, authenticated;

-- ---------- Make yourself the first admin ----------
-- Sign up in the app with your email first, then run this line with YOUR email:
--   insert into public.platform_admins(user_id) select id from auth.users where email = 'you@example.com';

-- ================= 003_waitlist.sql =================
-- freecall.ng migration 003: early access list. Run AFTER schema.sql and 002_admin_and_auth.sql.
-- Safe to run more than once.

-- Early access list. Run once in Supabase: SQL Editor > New query > paste > Run.
create table if not exists public.waitlist (
  id             uuid primary key default gen_random_uuid(),
  created_at     timestamptz not null default now(),
  business       text not null check (char_length(business) between 2 and 120),
  contact        text not null check (char_length(contact) between 5 and 160),
  business_type  text,
  team_size      text,
  calls_per_week text,
  budget         text,
  src            text
);

alter table public.waitlist enable row level security;

-- Visitors can add themselves. Nobody can read the list through the public key.
drop policy if exists "anyone can join" on public.waitlist;
create policy "anyone can join" on public.waitlist for insert to anon with check (true);
grant insert on public.waitlist to anon;

-- Read it in Supabase: Table Editor > waitlist (sort by created_at).
-- Or in the freecall.ng admin panel: /admin > Waitlist.

-- ---------- Admin access to the list ----------
create or replace function public.admin_waitlist(p_limit int default 100, p_offset int default 0) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_admin();
  return jsonb_build_object(
    'total', (select count(*) from public.waitlist),
    'rows', (select coalesce(jsonb_agg(to_jsonb(w) order by w.created_at desc), '[]'::jsonb)
             from (select * from public.waitlist order by created_at desc
                   limit least(greatest(p_limit, 1), 500) offset greatest(p_offset, 0)) w));
end $$;

create or replace function public.admin_delete_waitlist(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  delete from public.waitlist where id = p_id;
  perform public.admin_audit('delete_waitlist', p_id::text, null);
end $$;

revoke all on function public.admin_waitlist(int,int) from public, anon;
revoke all on function public.admin_delete_waitlist(uuid) from public, anon;
grant execute on function public.admin_waitlist(int,int) to authenticated;
grant execute on function public.admin_delete_waitlist(uuid) to authenticated;

-- ================= 004_admin_tenants.sql =================
-- freecall.ng migration 004: onboard businesses and manage users from the admin panel.
-- Run AFTER schema.sql, 002_admin_and_auth.sql and 003_waitlist.sql. Safe to run more than once.
--
-- Adds: create a business for a client (admin_create_business), assign or move users
-- (admin_assign_user), change roles and transfer ownership (admin_set_member_role),
-- owner/admin/agent invite codes made by the platform admin, rename a business,
-- a role summary on the overview, and a list of users who have no business yet.

-- Invites may now carry the owner role. Only platform admins can create such invites
-- (the business-side create_invite function still only allows admin and agent).
alter table public.invites drop constraint if exists invites_role_check;
alter table public.invites add constraint invites_role_check check (role in ('owner', 'admin', 'agent'));

-- ---------- Onboard a business ----------
-- Creates the call line. If p_owner_email belongs to an existing account that is not in a business yet,
-- that person becomes the owner straight away. Otherwise an owner invite code is made, to send to the client.
create or replace function public.admin_create_business(p_name text, p_slug text, p_plan text default 'free', p_owner_email text default '', p_note text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  bid uuid; slug_clean text := lower(trim(p_slug)); em text := lower(trim(coalesce(p_owner_email, '')));
  uid uuid; inv_code text; assigned boolean := false; existing_biz text;
begin
  perform public.require_admin();
  if char_length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Enter the business name.'; end if;
  if slug_clean in ('app','api','call','login','admin','www','help','status','privacy','terms','about','contact','security','acceptable-use','widget','config','index','static','assets','support','billing','pricing','blog','docs','sw','manifest','favicon','robots') then
    raise exception 'That link name is reserved. Please choose another.';
  end if;
  if slug_clean !~ '^[a-z0-9][a-z0-9-]{2,39}$' then raise exception 'Link name must be 3 to 40 letters, numbers or dashes.'; end if;
  if exists (select 1 from public.businesses where slug = slug_clean) then raise exception 'That link name is taken. Please choose another.'; end if;
  if not exists (select 1 from public.plans where code = coalesce(nullif(p_plan, ''), 'free')) then raise exception 'Unknown plan.'; end if;

  if em <> '' then
    select id into uid from auth.users where lower(email) = em;
    if uid is not null then
      select b.name into existing_biz from public.members m join public.businesses b on b.id = m.business_id where m.user_id = uid;
      if existing_biz is not null then
        raise exception '% already belongs to "%". Leave the owner email empty and use an invite, or move them from the Users tab first.', em, existing_biz;
      end if;
    end if;
  end if;

  insert into public.businesses(name, slug, plan, admin_note)
    values (trim(p_name), slug_clean, coalesce(nullif(p_plan, ''), 'free'), nullif(left(trim(coalesce(p_note, '')), 1000), ''))
    returning id into bid;

  if uid is not null then
    insert into public.members(user_id, business_id, role, display_name)
      values (uid, bid, 'owner', coalesce(nullif(split_part(em, '@', 1), ''), 'Owner'));
    assigned := true;
  else
    insert into public.invites(business_id, role) values (bid, 'owner') returning invites.code into inv_code;
  end if;

  perform public.admin_audit('create_business', bid::text, jsonb_build_object('slug', slug_clean, 'plan', coalesce(nullif(p_plan, ''), 'free'), 'owner_email', em, 'owner_assigned', assigned));
  return jsonb_build_object('id', bid, 'slug', slug_clean, 'owner_assigned', assigned, 'owner_email', em, 'invite_code', inv_code);
end $$;

-- ---------- Rename a business ----------
create or replace function public.admin_rename_business(p_id uuid, p_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  if char_length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Enter the business name.'; end if;
  update public.businesses set name = left(trim(p_name), 80) where id = p_id;
  if not found then raise exception 'Business not found.'; end if;
  perform public.admin_audit('rename_business', p_id::text, jsonb_build_object('name', trim(p_name)));
end $$;

-- ---------- Assign a user to a business ----------
-- A person belongs to one business at a time. p_move = true moves them if they are already in another one.
-- Making someone the owner turns the previous owner into an admin, so a business always has one owner.
create or replace function public.admin_assign_user(p_email text, p_business uuid, p_role text default 'agent', p_name text default '', p_move boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare
  uid uuid; em text := lower(trim(coalesce(p_email, ''))); cur public.members%rowtype; cur_name text; nm text; had boolean; moved boolean := false;
begin
  perform public.require_admin();
  if p_role not in ('owner', 'admin', 'agent') then raise exception 'Role must be owner, admin or agent.'; end if;
  if not exists (select 1 from public.businesses where id = p_business) then raise exception 'Business not found.'; end if;
  select id into uid from auth.users where lower(email) = em;
  if uid is null then raise exception 'No account with that email. Ask them to sign up at /app first, or create an invite code for them.'; end if;

  select * into cur from public.members where user_id = uid;
  had := found;
  if had and cur.business_id <> p_business then
    moved := true;
    select name into cur_name from public.businesses where id = cur.business_id;
    if not coalesce(p_move, false) then
      raise exception '% already belongs to "%". Tick "Move them" to change their business.', em, cur_name;
    end if;
    if cur.role = 'owner' and not exists (select 1 from public.members where business_id = cur.business_id and role = 'owner' and user_id <> uid) then
      -- Promote the longest-serving admin (or agent) of the business they leave, so it is never ownerless.
      update public.members set role = 'owner'
        where user_id = (select user_id from public.members where business_id = cur.business_id and user_id <> uid order by (role = 'admin') desc, created_at limit 1);
    end if;
  end if;

  nm := coalesce(nullif(trim(coalesce(p_name, '')), ''), cur.display_name, nullif(split_part(em, '@', 1), ''), 'Agent');

  if p_role = 'owner' then
    update public.members set role = 'admin' where business_id = p_business and role = 'owner' and user_id <> uid;
  end if;

  insert into public.members(user_id, business_id, role, display_name) values (uid, p_business, p_role, left(nm, 60))
    on conflict (user_id) do update set business_id = excluded.business_id, role = excluded.role, display_name = excluded.display_name;

  perform public.admin_audit('assign_user', em, jsonb_build_object('business', p_business, 'role', p_role, 'moved', moved));
end $$;

-- ---------- Change a member's role ----------
create or replace function public.admin_set_member_role(p_business uuid, p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
declare cur text;
begin
  perform public.require_admin();
  if p_role not in ('owner', 'admin', 'agent') then raise exception 'Role must be owner, admin or agent.'; end if;
  select role into cur from public.members where user_id = p_user and business_id = p_business;
  if cur is null then raise exception 'That person is not in this business.'; end if;
  if cur = p_role then return; end if;
  if cur = 'owner' and p_role <> 'owner' and not exists (select 1 from public.members where business_id = p_business and role = 'owner' and user_id <> p_user) then
    raise exception 'A business needs an owner. Make someone else the owner instead.';
  end if;
  if p_role = 'owner' then
    update public.members set role = 'admin' where business_id = p_business and role = 'owner' and user_id <> p_user;
  end if;
  update public.members set role = p_role where user_id = p_user and business_id = p_business;
  perform public.admin_audit('set_member_role', p_user::text, jsonb_build_object('business', p_business, 'role', p_role));
end $$;

-- Replace the older remove-member so the owner cannot be removed by accident.
create or replace function public.admin_remove_member(p_business uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  if exists (select 1 from public.members where business_id = p_business and user_id = p_user and role = 'owner') then
    raise exception 'This person is the owner. Make someone else the owner first, or delete the business.';
  end if;
  delete from public.members where business_id = p_business and user_id = p_user;
  perform public.admin_audit('remove_member', p_user::text, jsonb_build_object('business', p_business));
end $$;

-- ---------- Invite codes made by the platform admin ----------
create or replace function public.admin_create_invite(p_business uuid, p_role text default 'agent') returns text
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  perform public.require_admin();
  if p_role not in ('owner', 'admin', 'agent') then raise exception 'Role must be owner, admin or agent.'; end if;
  if not exists (select 1 from public.businesses where id = p_business) then raise exception 'Business not found.'; end if;
  insert into public.invites(business_id, role) values (p_business, p_role) returning invites.code into c;
  perform public.admin_audit('create_invite', p_business::text, jsonb_build_object('role', p_role));
  return c;
end $$;

create or replace function public.admin_revoke_invite(p_code text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  delete from public.invites where code = lower(trim(p_code)) and used_by is null;
  perform public.admin_audit('revoke_invite', lower(trim(p_code)), null);
end $$;

-- ---------- Business detail, now with the list of open invites ----------
create or replace function public.admin_business_detail(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  perform public.require_admin();
  select jsonb_build_object(
    'business', (select to_jsonb(b) from public.businesses b where b.id = p_id),
    'members', (select coalesce(jsonb_agg(jsonb_build_object('user_id', m.user_id, 'email', u.email, 'role', m.role, 'name', m.display_name,
                  'last_sign_in_at', u.last_sign_in_at, 'banned', coalesce(u.banned_until > now(), false)) order by (m.role = 'owner') desc, (m.role = 'admin') desc, m.created_at), '[]'::jsonb)
                from public.members m join auth.users u on u.id = m.user_id where m.business_id = p_id),
    'invites', (select coalesce(jsonb_agg(jsonb_build_object('code', i.code, 'role', i.role, 'created_at', i.created_at) order by i.created_at desc), '[]'::jsonb)
                from public.invites i where i.business_id = p_id and i.used_by is null),
    'open_invites', (select count(*) from public.invites where business_id = p_id and used_by is null),
    'calls_total', (select count(*) from public.calls where business_id = p_id),
    'calls_30d', (select count(*) from public.calls where business_id = p_id and created_at > now() - interval '30 days'),
    'answered_30d', (select count(*) from public.calls where business_id = p_id and created_at > now() - interval '30 days' and answered_at is not null),
    'recordings', (select count(*) from public.calls where business_id = p_id and recording_path is not null),
    'messages_new', (select count(*) from public.messages where business_id = p_id and status = 'new'),
    'recent_calls', (select coalesce(jsonb_agg(to_jsonb(c)), '[]'::jsonb) from (
        select id, created_at, status, source, wait_seconds, duration_seconds, rating
        from public.calls where business_id = p_id order by created_at desc limit 15) c)
  ) into r;
  return r;
end $$;

-- ---------- Users who are not in any business yet (for the Assign form) ----------
create or replace function public.admin_free_users(p_search text default '') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s text := trim(coalesce(p_search, ''));
begin
  perform public.require_admin();
  return (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from (
    select u.email, u.created_at from auth.users u
    where not exists (select 1 from public.members m where m.user_id = u.id)
      and (s = '' or u.email ilike '%' || s || '%')
    order by u.created_at desc limit 100) x);
end $$;

-- ---------- Overview, now with a role summary ----------
create or replace function public.admin_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  perform public.require_admin();
  select jsonb_build_object(
    'businesses', (select count(*) from public.businesses),
    'users', (select count(*) from auth.users),
    'suspended', (select count(*) from public.businesses where suspended),
    'new_businesses_7d', (select count(*) from public.businesses where created_at > now() - interval '7 days'),
    'active_businesses_30d', (select count(distinct business_id) from public.calls where created_at > now() - interval '30 days'),
    'calls_7d', (select count(*) from public.calls where created_at > now() - interval '7 days'),
    'calls_30d', (select count(*) from public.calls where created_at > now() - interval '30 days'),
    'answered_30d', (select count(*) from public.calls where created_at > now() - interval '30 days' and answered_at is not null),
    'minutes_30d', (select coalesce(round(sum(duration_seconds) / 60.0), 0) from public.calls where created_at > now() - interval '30 days'),
    'messages_30d', (select count(*) from public.messages where created_at > now() - interval '30 days'),
    'by_plan', (select coalesce(jsonb_object_agg(plan, n), '{}'::jsonb) from (select plan, count(*) n from public.businesses group by plan) p),
    'roles', jsonb_build_object(
      'platform_admins', (select count(*) from public.platform_admins),
      'owners', (select count(*) from public.members where role = 'owner'),
      'admins', (select count(*) from public.members where role = 'admin'),
      'agents', (select count(*) from public.members where role = 'agent'),
      'unassigned', (select count(*) from auth.users u where not exists (select 1 from public.members m where m.user_id = u.id)),
      'open_invites', (select count(*) from public.invites where used_by is null)),
    'daily', (select coalesce(jsonb_agg(jsonb_build_object('day', d::date, 'calls', coalesce(c.n, 0), 'answered', coalesce(c.a, 0)) order by d), '[]'::jsonb)
              from generate_series(current_date - 13, current_date, interval '1 day') d
              left join (select created_at::date as dd, count(*) n, count(*) filter (where answered_at is not null) a
                         from public.calls where created_at >= current_date - 13 group by 1) c on c.dd = d::date)
  ) into r;
  return r;
end $$;

-- ---------- Permissions ----------
do $$
declare f text;
begin
  foreach f in array array[
    'admin_create_business(text,text,text,text,text)', 'admin_rename_business(uuid,text)',
    'admin_assign_user(text,uuid,text,text,boolean)', 'admin_set_member_role(uuid,uuid,text)',
    'admin_remove_member(uuid,uuid)', 'admin_create_invite(uuid,text)', 'admin_revoke_invite(text)',
    'admin_business_detail(uuid)', 'admin_free_users(text)', 'admin_overview()']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;


-- ================= 005_fix_voicemail_upload.sql =================
-- Fixes: "new row violates row-level security policy" when a caller leaves a voice note.
-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to re-run.
-- Lets anonymous visitors prove a business exists without reading the businesses table.
create or replace function public.business_exists(p_id text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.businesses b where b.id::text = p_id) $$;
grant execute on function public.business_exists(text) to anon, authenticated;

drop policy if exists vm_insert on storage.objects;
create policy vm_insert on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'voicemails' and public.business_exists((storage.foldername(name))[1]));


-- ================= 006_superadmins_and_live.sql =================
-- freecall.ng migration 006: two superadmin accounts + live data for the admin dashboard.
-- Run AFTER 004 (and 005). Safe to run more than once.
-- SECURITY: this file contains the starting password. After your first sign-in, change it
-- (Admin > sign in > "Forgot password", or Supabase > Authentication > Users) and delete the password from this file.

do $$
declare
  em text; uid uuid;
  emails text[] := array['fecundintegrated@gmail.com', 'fecundcollection@gmail.com'];
  pw text := 'Game2026';
begin
  foreach em in array emails loop
    select id into uid from auth.users where lower(email) = em;
    if uid is null then
      uid := gen_random_uuid();
      insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
        raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
        confirmation_token, recovery_token, email_change, email_change_token_new, email_change_token_current, reauthentication_token, phone_change, phone_change_token)
      values ('00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', em,
        extensions.crypt(pw, extensions.gen_salt('bf')), now(),
        '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '', '', '', '', '');
    else
      update auth.users set encrypted_password = extensions.crypt(pw, extensions.gen_salt('bf')),
        email_confirmed_at = coalesce(email_confirmed_at, now()), updated_at = now() where id = uid;
    end if;
    if not exists (select 1 from auth.identities where user_id = uid and provider = 'email') then
      insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
      values (gen_random_uuid(), uid, uid::text, jsonb_build_object('sub', uid::text, 'email', em, 'email_verified', true), 'email', now(), now(), now());
    end if;
    insert into public.platform_admins(user_id) values (uid) on conflict do nothing;
  end loop;
end $$;

-- ---------- Live view for the admin dashboard ----------
create or replace function public.admin_live() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  perform public.require_admin();
  select jsonb_build_object(
    'now', now(),
    'waiting', (select count(*) from public.calls where status = 'waiting'),
    'active', (select count(*) from public.calls where status = 'active'),
    'calls_today', (select count(*) from public.calls where created_at > date_trunc('day', now() at time zone 'Africa/Lagos') at time zone 'Africa/Lagos'),
    'answered_today', (select count(*) from public.calls where answered_at is not null and created_at > date_trunc('day', now() at time zone 'Africa/Lagos') at time zone 'Africa/Lagos'),
    'messages_new', (select count(*) from public.messages where status = 'new'),
    'live_calls', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'business', b.name, 'status', c.status, 'since', coalesce(c.answered_at, c.created_at), 'source', c.source) order by c.created_at), '[]'::jsonb)
                   from public.calls c join public.businesses b on b.id = c.business_id where c.status in ('waiting', 'active')),
    'top', (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from (
              select b.id, b.name, b.slug, b.plan, count(c.id) as calls, count(c.id) filter (where c.answered_at is not null) as answered
              from public.businesses b join public.calls c on c.business_id = b.id and c.created_at > now() - interval '30 days'
              group by b.id order by count(c.id) desc limit 6) t),
    'hours', (select coalesce(jsonb_agg(jsonb_build_object('h', h, 'n', coalesce(x.n, 0)) order by h), '[]'::jsonb)
              from generate_series(0, 23) h
              left join (select extract(hour from created_at at time zone 'Africa/Lagos')::int as hh, count(*) n
                         from public.calls where created_at > now() - interval '30 days' group by 1) x on x.hh = h),
    'feed', (select coalesce(jsonb_agg(to_jsonb(f)), '[]'::jsonb) from (
              select * from (
                select c.created_at as at, 'call'::text as kind, b.name as who,
                       case c.status when 'waiting' then 'is ringing' when 'active' then 'is on a call' when 'ended' then 'call finished' else 'missed call' end as what
                  from public.calls c join public.businesses b on b.id = c.business_id
                union all
                select m.created_at, 'message', b.name, case m.kind when 'voicemail' then 'got a voicemail' else 'got a callback request' end
                  from public.messages m join public.businesses b on b.id = m.business_id
                union all
                select b.created_at, 'business', b.name, 'was onboarded'
                  from public.businesses b
                union all
                select w.created_at, 'waitlist', w.business, 'joined the waitlist'
                  from public.waitlist w
              ) u order by at desc limit 25) f)
  ) into r;
  return r;
end $$;
revoke all on function public.admin_live() from public, anon;
grant execute on function public.admin_live() to authenticated;


-- ================= 007_partnerships.sql =================
-- freecall.ng migration 007: partnerships, LOI tracking, traction reports.
-- Run AFTER 002, 003, 004 and 006. Safe to run more than once.
-- Adds: organisation type and pipeline stage, LOI / MoU tracking with a private file store,
-- follow-up reminders, a "do not count" flag for test accounts, an NGO pilot plan,
-- a pipeline summary for the Overview, and a traction report for funders.

-- ---------- Columns ----------
alter table public.businesses
  add column if not exists org_type text,
  add column if not exists sector text,
  add column if not exists state text,
  add column if not exists lga text,
  add column if not exists stage text not null default 'prospect',
  add column if not exists signatory_name text,
  add column if not exists signatory_title text,
  add column if not exists contact_email text,
  add column if not exists contact_phone text,
  add column if not exists loi_requested_on date,
  add column if not exists loi_received_on date,
  add column if not exists loi_path text,
  add column if not exists mou_signed_on date,
  add column if not exists terms_accepted_on date,
  add column if not exists pilot_started_on date,
  add column if not exists next_follow_up date,
  add column if not exists exclude_from_metrics boolean not null default false;

alter table public.businesses drop constraint if exists businesses_stage_check;
alter table public.businesses add constraint businesses_stage_check
  check (stage in ('prospect', 'contacted', 'pilot', 'loi_requested', 'loi_received', 'declined'));
alter table public.businesses drop constraint if exists businesses_org_type_check;
alter table public.businesses add constraint businesses_org_type_check
  check (org_type is null or org_type in ('ngo', 'sme', 'faith', 'school', 'clinic', 'government', 'other'));

-- A waitlist entry can be marked as turned into a business.
alter table public.waitlist add column if not exists converted_to uuid references public.businesses(id) on delete set null;

-- ---------- NGO pilot plan ----------
insert into public.plans(code, name, price_usd, max_agents, included_minutes, retention_days, sort)
values ('pilot', 'NGO pilot', 0, 5, 3000, 90, 6) on conflict (code) do nothing;

-- ---------- Private file store for signed letters (admins only) ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('loi-docs', 'loi-docs', false, 10485760, array['application/pdf', 'image/jpeg', 'image/png'])
on conflict (id) do nothing;
drop policy if exists loi_admin_all on storage.objects;
create policy loi_admin_all on storage.objects for all to authenticated
  using (bucket_id = 'loi-docs' and public.is_platform_admin())
  with check (bucket_id = 'loi-docs' and public.is_platform_admin());

-- ---------- Save partnership details ----------
-- Only the fields you send are changed. Dates are sent as YYYY-MM-DD, empty text clears a field.
create or replace function public.admin_set_partnership(p_id uuid, p_data jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare d jsonb := coalesce(p_data, '{}'::jsonb); b public.businesses%rowtype; new_stage text;
begin
  perform public.require_admin();
  select * into b from public.businesses where id = p_id;
  if not found then raise exception 'Business not found.'; end if;
  new_stage := case when d ? 'stage' then d->>'stage' else b.stage end;
  if new_stage not in ('prospect', 'contacted', 'pilot', 'loi_requested', 'loi_received', 'declined') then raise exception 'Unknown stage.'; end if;
  if d ? 'org_type' and nullif(d->>'org_type', '') is not null and d->>'org_type' not in ('ngo', 'sme', 'faith', 'school', 'clinic', 'government', 'other') then raise exception 'Unknown organisation type.'; end if;

  update public.businesses set
    org_type = case when d ? 'org_type' then nullif(d->>'org_type', '') else org_type end,
    sector = case when d ? 'sector' then nullif(left(trim(d->>'sector'), 80), '') else sector end,
    state = case when d ? 'state' then nullif(left(trim(d->>'state'), 60), '') else state end,
    lga = case when d ? 'lga' then nullif(left(trim(d->>'lga'), 80), '') else lga end,
    stage = new_stage,
    signatory_name = case when d ? 'signatory_name' then nullif(left(trim(d->>'signatory_name'), 120), '') else signatory_name end,
    signatory_title = case when d ? 'signatory_title' then nullif(left(trim(d->>'signatory_title'), 120), '') else signatory_title end,
    contact_email = case when d ? 'contact_email' then nullif(left(lower(trim(d->>'contact_email')), 160), '') else contact_email end,
    contact_phone = case when d ? 'contact_phone' then nullif(left(trim(d->>'contact_phone'), 40), '') else contact_phone end,
    loi_requested_on = case when d ? 'loi_requested_on' then nullif(d->>'loi_requested_on', '')::date else loi_requested_on end,
    loi_received_on = case when d ? 'loi_received_on' then nullif(d->>'loi_received_on', '')::date else loi_received_on end,
    mou_signed_on = case when d ? 'mou_signed_on' then nullif(d->>'mou_signed_on', '')::date else mou_signed_on end,
    terms_accepted_on = case when d ? 'terms_accepted_on' then nullif(d->>'terms_accepted_on', '')::date else terms_accepted_on end,
    pilot_started_on = case when d ? 'pilot_started_on' then nullif(d->>'pilot_started_on', '')::date else pilot_started_on end,
    next_follow_up = case when d ? 'next_follow_up' then nullif(d->>'next_follow_up', '')::date else next_follow_up end,
    exclude_from_metrics = case when d ? 'exclude_from_metrics' then coalesce((d->>'exclude_from_metrics')::boolean, false) else exclude_from_metrics end,
    loi_path = case when d ? 'loi_path' then nullif(d->>'loi_path', '') else loi_path end
  where id = p_id;

  -- Moving to "LOI received" stamps today's date if no date was given.
  update public.businesses set loi_received_on = coalesce(loi_received_on, current_date) where id = p_id and stage = 'loi_received';
  update public.businesses set loi_requested_on = coalesce(loi_requested_on, current_date) where id = p_id and stage = 'loi_requested';
  update public.businesses set pilot_started_on = coalesce(pilot_started_on, current_date) where id = p_id and stage in ('pilot', 'loi_requested', 'loi_received');

  perform public.admin_audit('set_partnership', p_id::text, jsonb_build_object('stage', new_stage));
end $$;

-- ---------- Waitlist: mark as onboarded ----------
create or replace function public.admin_waitlist_convert(p_id uuid, p_business uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  update public.waitlist set converted_to = p_business where id = p_id;
  perform public.admin_audit('convert_waitlist', p_id::text, jsonb_build_object('business', p_business));
end $$;

-- ---------- LOI target ----------
create or replace function public.admin_set_loi_target(p_target int) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  insert into public.platform_settings(key, value, updated_at) values ('loi_target', to_jsonb(greatest(1, least(coalesce(p_target, 10), 1000))), now())
    on conflict (key) do update set value = excluded.value, updated_at = now();
end $$;

-- ---------- Business list, now with partnership columns and a stage filter ----------
drop function if exists public.admin_businesses(text, int, int);
create or replace function public.admin_businesses(p_search text default '', p_limit int default 50, p_offset int default 0, p_stage text default '') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb; s text := trim(coalesce(p_search, ''));
begin
  perform public.require_admin();
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) into r from (
    select b.id, b.name, b.slug, b.plan, b.suspended, b.created_at, b.admin_note,
      b.org_type, b.sector, b.state, b.lga, b.stage, b.contact_email, b.contact_phone, b.signatory_name,
      b.loi_requested_on, b.loi_received_on, b.mou_signed_on, b.pilot_started_on, b.next_follow_up, b.exclude_from_metrics,
      (select u.email from public.members m join auth.users u on u.id = m.user_id where m.business_id = b.id and m.role = 'owner' limit 1) as owner_email,
      (select count(*) from public.members m where m.business_id = b.id) as members,
      (select count(*) from public.calls c where c.business_id = b.id and c.created_at > now() - interval '30 days') as calls_30d,
      (select coalesce(round(sum(c.duration_seconds) / 60.0, 1), 0) from public.calls c where c.business_id = b.id and c.created_at > now() - interval '30 days') as minutes_30d,
      (select max(c.created_at) from public.calls c where c.business_id = b.id) as last_call
    from public.businesses b
    where (coalesce(p_stage, '') = '' or b.stage = p_stage)
      and (s = '' or b.name ilike '%' || s || '%' or b.slug ilike '%' || s || '%' or b.signatory_name ilike '%' || s || '%'
       or exists (select 1 from public.members m join auth.users u on u.id = m.user_id where m.business_id = b.id and u.email ilike '%' || s || '%'))
    order by b.created_at desc
    limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)
  ) x;
  return r;
end $$;

-- ---------- Pipeline summary for the Overview ----------
create or replace function public.admin_pipeline() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_admin();
  return jsonb_build_object(
    'target', coalesce((select (value #>> '{}')::int from public.platform_settings where key = 'loi_target'), 10),
    'loi_received', (select count(*) from public.businesses where stage = 'loi_received' or loi_received_on is not null),
    'loi_requested', (select count(*) from public.businesses where stage = 'loi_requested'),
    'mou_signed', (select count(*) from public.businesses where mou_signed_on is not null),
    'stages', (select coalesce(jsonb_object_agg(stage, n), '{}'::jsonb) from (select stage, count(*) n from public.businesses group by stage) s),
    'types', (select coalesce(jsonb_object_agg(coalesce(org_type, 'unset'), n), '{}'::jsonb) from (select org_type, count(*) n from public.businesses group by org_type) t),
    'due', (select coalesce(jsonb_agg(to_jsonb(d) order by d.next_follow_up), '[]'::jsonb) from (
              select id, name, stage, next_follow_up, contact_phone, contact_email from public.businesses
              where next_follow_up is not null and next_follow_up <= current_date + 3 and stage not in ('loi_received', 'declined')
              order by next_follow_up limit 12) d));
end $$;

-- ---------- Traction report ----------
-- Counts only businesses that are not flagged "do not count" (test and internal accounts).
create or replace function public.admin_traction(p_from date default null, p_to date default null, p_org_type text default '') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare f timestamptz := coalesce(p_from, date '2000-01-01')::timestamptz; t timestamptz := (coalesce(p_to, current_date) + 1)::timestamptz; ot text := coalesce(p_org_type, ''); r jsonb;
begin
  perform public.require_admin();
  with biz as (
    select b.* from public.businesses b
    where not b.exclude_from_metrics and b.stage <> 'declined' and (ot = '' or b.org_type = ot)
  ), cl as (
    select c.* from public.calls c join biz on biz.id = c.business_id where c.created_at >= f and c.created_at < t
  ), per as (
    select biz.id, biz.name, biz.slug, biz.org_type, biz.sector, biz.state, biz.lga, biz.stage, biz.created_at, biz.pilot_started_on,
      count(cl.id) as calls, count(cl.id) filter (where cl.answered_at is not null) as answered,
      coalesce(round(sum(cl.duration_seconds) / 60.0, 1), 0) as minutes,
      round(avg(cl.rating)::numeric, 2) as avg_rating, count(cl.rating) as ratings,
      (select count(*) from public.messages m where m.business_id = biz.id and m.kind = 'voicemail' and m.created_at >= f and m.created_at < t) as voicemails,
      (select count(*) from public.messages m where m.business_id = biz.id and m.kind = 'callback' and m.created_at >= f and m.created_at < t) as callbacks,
      max(cl.created_at) as last_call
    from biz left join cl on cl.business_id = biz.id
    group by biz.id, biz.name, biz.slug, biz.org_type, biz.sector, biz.state, biz.lga, biz.stage, biz.created_at, biz.pilot_started_on
  )
  select jsonb_build_object(
    'from', p_from, 'to', coalesce(p_to, current_date), 'generated', now(),
    'excluded', (select count(*) from public.businesses where exclude_from_metrics),
    'orgs', (select count(*) from biz),
    'orgs_active', (select count(*) from per where calls > 0),
    'ngos', (select count(*) from biz where org_type = 'ngo'),
    'calls', (select count(*) from cl),
    'answered', (select count(*) from cl where answered_at is not null),
    'minutes', (select coalesce(round(sum(duration_seconds) / 60.0), 0) from cl),
    'voicemails', (select coalesce(sum(voicemails), 0) from per),
    'callbacks', (select coalesce(sum(callbacks), 0) from per),
    'avg_rating', (select round(avg(rating)::numeric, 2) from cl where rating is not null),
    'ratings', (select count(*) from cl where rating is not null),
    'loi_received', (select count(*) from biz where stage = 'loi_received' or loi_received_on is not null),
    'monthly', (select coalesce(jsonb_agg(jsonb_build_object('m', to_char(m, 'Mon YYYY'), 'calls', n) order by m), '[]'::jsonb)
                from (select date_trunc('month', created_at) as m, count(*) n from cl group by 1) q),
    'by_type', (select coalesce(jsonb_agg(jsonb_build_object('type', coalesce(org_type, 'unset'), 'orgs', n, 'calls', c) order by n desc), '[]'::jsonb)
                from (select org_type, count(*) n, sum(calls) c from per group by org_type) q),
    'by_state', (select coalesce(jsonb_agg(jsonb_build_object('state', coalesce(state, 'unset'), 'orgs', n, 'calls', c) order by n desc), '[]'::jsonb)
                from (select state, count(*) n, sum(calls) c from per group by state) q),
    'rows', (select coalesce(jsonb_agg(to_jsonb(per) order by per.calls desc, per.name), '[]'::jsonb) from per)
  ) into r;
  return r;
end $$;

-- ---------- Permissions ----------
do $$
declare f text;
begin
  foreach f in array array['admin_set_partnership(uuid,jsonb)', 'admin_waitlist_convert(uuid,uuid)', 'admin_set_loi_target(int)',
    'admin_businesses(text,int,int,text)', 'admin_pipeline()', 'admin_traction(date,date,text)']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
