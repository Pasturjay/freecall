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

-- New accounts get a random password that is shown ONCE in the result table at the bottom. Copy it, sign in, then change it.
-- Accounts that already exist keep their current password. No password is stored in this file.
create temp table if not exists new_admin_logins(email text, password text);
truncate new_admin_logins;
do $$
declare
  em text; uid uuid; pw text;
  emails text[] := array['fecundintegrated@gmail.com', 'fecundcollection@gmail.com'];
begin
  foreach em in array emails loop
    select id into uid from auth.users where lower(email) = em;
    if uid is null then
      uid := gen_random_uuid();
      pw := translate(encode(extensions.gen_random_bytes(15), 'base64'), '+/=', 'xyz');
      insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
        raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
        confirmation_token, recovery_token, email_change, email_change_token_new, email_change_token_current, reauthentication_token, phone_change, phone_change_token)
      values ('00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', em,
        extensions.crypt(pw, extensions.gen_salt('bf')), now(),
        '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '', '', '', '', '');
      insert into new_admin_logins values (em, pw);
    else
      update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()), updated_at = now() where id = uid;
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

-- Make the API pick up the new functions straight away.
notify pgrst, 'reload schema';

-- Your new login details (shown once):
select email, password from new_admin_logins
union all select 'No new account was created. Existing accounts keep their current password.', '' where not exists (select 1 from new_admin_logins);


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

-- Make the API pick up the new functions straight away.
notify pgrst, 'reload schema';


-- ================= 008_assist_records.sql =================
-- freecall.ng migration 008: resolution records for guided support calls, call-quality data, more organisation types.
-- Run AFTER 007. Safe to run more than once.

alter table public.businesses drop constraint if exists businesses_org_type_check;
alter table public.businesses add constraint businesses_org_type_check
  check (org_type is null or org_type in ('ngo', 'sme', 'fintech', 'ecommerce', 'faith', 'school', 'clinic', 'government', 'other'));

-- One record per call: what the problem was, what steps were given, how it ended, and how the connection behaved.
create table if not exists public.call_resolutions (
  call_id uuid primary key references public.calls(id) on delete cascade,
  business_id uuid not null references public.businesses(id) on delete cascade,
  agent_id uuid references auth.users(id) on delete set null,
  category text,
  outcome text not null default 'pending' check (outcome in ('pending', 'resolved', 'follow_up', 'escalated', 'unresolved')),
  summary text,
  ai_used boolean not null default false,
  tags text[] not null default '{}',
  steps jsonb not null default '[]'::jsonb,
  media jsonb not null default '{}'::jsonb,
  screen_shared boolean not null default false,
  screenshots int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists call_resolutions_biz_idx on public.call_resolutions(business_id, created_at desc);
alter table public.call_resolutions enable row level security;
drop policy if exists res_select on public.call_resolutions;
create policy res_select on public.call_resolutions for select to authenticated using (business_id = public.my_business_id());
revoke all on public.call_resolutions from anon;
grant select on public.call_resolutions to authenticated;

-- Agents save or update the record of a call that belongs to their business. Only the fields sent are changed.
create or replace function public.save_resolution(p_call uuid, p_data jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare d jsonb := coalesce(p_data, '{}'::jsonb); c public.calls%rowtype; oc text; tg text[];
begin
  select * into c from public.calls where id = p_call;
  if not found or c.business_id is distinct from public.my_business_id() then raise exception 'Not allowed.'; end if;
  oc := coalesce(nullif(d->>'outcome', ''), 'pending');
  if oc not in ('pending', 'resolved', 'follow_up', 'escalated', 'unresolved') then oc := 'pending'; end if;
  if d ? 'tags' and jsonb_typeof(d->'tags') = 'array' then
    select coalesce(array_agg(left(lower(trim(t)), 30)), '{}') into tg from (select jsonb_array_elements_text(d->'tags') t limit 8) x where trim(t) <> '';
  else tg := null; end if;
  if length(coalesce((d->'steps')::text, '')) > 12000 or length(coalesce((d->'media')::text, '')) > 4000 then raise exception 'Record is too large.'; end if;

  insert into public.call_resolutions(call_id, business_id, agent_id, category, outcome, summary, ai_used, tags, steps, media, screen_shared, screenshots)
  values (p_call, c.business_id, auth.uid(), nullif(left(trim(d->>'category'), 60), ''), oc, nullif(left(trim(d->>'summary'), 4000), ''),
          coalesce((d->>'ai_used')::boolean, false), coalesce(tg, '{}'),
          case when jsonb_typeof(d->'steps') = 'array' then d->'steps' else '[]'::jsonb end,
          case when jsonb_typeof(d->'media') = 'object' then d->'media' else '{}'::jsonb end,
          coalesce((d->>'screen_shared')::boolean, false), greatest(0, least(coalesce((d->>'screenshots')::int, 0), 200)))
  on conflict (call_id) do update set
    category = case when d ? 'category' then nullif(left(trim(d->>'category'), 60), '') else call_resolutions.category end,
    outcome = case when d ? 'outcome' then oc else call_resolutions.outcome end,
    summary = case when d ? 'summary' then nullif(left(trim(d->>'summary'), 4000), '') else call_resolutions.summary end,
    ai_used = call_resolutions.ai_used or coalesce((d->>'ai_used')::boolean, false),
    tags = case when tg is not null then tg else call_resolutions.tags end,
    steps = case when jsonb_typeof(d->'steps') = 'array' then d->'steps' else call_resolutions.steps end,
    media = case when jsonb_typeof(d->'media') = 'object' then d->'media' else call_resolutions.media end,
    screen_shared = call_resolutions.screen_shared or coalesce((d->>'screen_shared')::boolean, false),
    screenshots = case when d ? 'screenshots' then greatest(0, least((d->>'screenshots')::int, 200)) else call_resolutions.screenshots end,
    updated_at = now();
end $$;
revoke all on function public.save_resolution(uuid, jsonb) from public, anon;
grant execute on function public.save_resolution(uuid, jsonb) to authenticated;

-- ---------- Platform admin: how well are guided calls going, and how healthy are the connections? ----------
create or replace function public.admin_assist_summary(p_from date default null, p_to date default null, p_org_type text default '') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare f timestamptz := coalesce(p_from, date '2000-01-01')::timestamptz; t timestamptz := (coalesce(p_to, current_date) + 1)::timestamptz; ot text := coalesce(p_org_type, ''); r jsonb;
begin
  perform public.require_admin();
  with x as (
    select cr.*, b.name as bname from public.call_resolutions cr
    join public.businesses b on b.id = cr.business_id
    where not b.exclude_from_metrics and (ot = '' or b.org_type = ot) and cr.created_at >= f and cr.created_at < t
  )
  select jsonb_build_object(
    'records', (select count(*) from x),
    'resolved', (select count(*) from x where outcome = 'resolved'),
    'follow_up', (select count(*) from x where outcome = 'follow_up'),
    'escalated', (select count(*) from x where outcome = 'escalated'),
    'unresolved', (select count(*) from x where outcome = 'unresolved'),
    'screen_assisted', (select count(*) from x where screen_shared or screenshots > 0),
    'ai_assisted', (select count(*) from x where ai_used),
    'with_media', (select count(*) from x where media <> '{}'::jsonb),
    'relayed', (select count(*) from x where media->>'conn' = 'relay'),
    'direct', (select count(*) from x where media->>'conn' in ('direct', 'local')),
    'one_way', (select count(*) from x where coalesce((media->>'theyCannotHear')::boolean, false) or coalesce((media->>'weCannotHear')::boolean, false)),
    'sound_blocked', (select count(*) from x where coalesce((media->>'theyBlocked')::boolean, false)),
    'mic_silent', (select count(*) from x where coalesce((media->>'micSilent')::boolean, false)),
    'no_turn', (select count(*) from x where media ? 'turn' and not coalesce((media->>'turn')::boolean, false)),
    'by_category', (select coalesce(jsonb_agg(jsonb_build_object('category', coalesce(category, 'Not set'), 'n', n, 'resolved', rs) order by n desc), '[]'::jsonb)
                    from (select category, count(*) n, count(*) filter (where outcome = 'resolved') rs from x group by category limit 12) q),
    'recent_trouble', (select coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) from (
        select bname as business, created_at, media->>'conn' as conn,
               coalesce((media->>'theyCannotHear')::boolean, false) as they_cannot_hear, coalesce((media->>'weCannotHear')::boolean, false) as we_cannot_hear,
               coalesce((media->>'theyBlocked')::boolean, false) as sound_blocked, coalesce((media->>'micSilent')::boolean, false) as mic_silent
        from x where coalesce((media->>'theyCannotHear')::boolean, false) or coalesce((media->>'weCannotHear')::boolean, false)
                  or coalesce((media->>'theyBlocked')::boolean, false) or coalesce((media->>'micSilent')::boolean, false)
        order by created_at desc limit 10) q)
  ) into r;
  return r;
end $$;
revoke all on function public.admin_assist_summary(date, date, text) from public, anon;
grant execute on function public.admin_assist_summary(date, date, text) to authenticated;

notify pgrst, 'reload schema';


-- ================= 009_security.sql =================
-- freecall.ng migration 009: security hardening and threat monitoring.
-- Run AFTER 008. Safe to run more than once.
--
-- What this adds
--  1. A tamper-evident security log. Every entry carries a SHA-256 hash of the entry before it (a hash chain, the same
--     idea that makes a blockchain tamper-evident). Rows cannot be edited or deleted through the app, and any change
--     made some other way breaks the chain and shows up when you press "Verify" in the admin Security tab.
--  2. Rate limits on the public endpoints that are tied to the network address, not to a value the caller can change.
--  3. Source tracking: country, network (ASN) and a masked address for each event, so you can see where attacks come from.
--  4. A blocklist, plus optional two-step verification (authenticator app) that is enforced on the server for admins.
--  5. Size limits on public inputs and uploads.
-- Honest limit: nothing here makes a system unhackable. This closes the gaps found in the review and makes attacks visible.

create extension if not exists pgcrypto with schema extensions;

-- ---------- Private configuration (nobody can read it through the API) ----------
create table if not exists public.security_config (id boolean primary key default true check (id), salt text not null);
insert into public.security_config(id, salt) values (true, encode(extensions.gen_random_bytes(16), 'hex')) on conflict (id) do nothing;
alter table public.security_config enable row level security;
revoke all on public.security_config from public, anon, authenticated;

create table if not exists public.sec_blocks (
  ip_hash text primary key, reason text, created_by uuid, created_at timestamptz not null default now(), expires_at timestamptz
);
alter table public.sec_blocks enable row level security;
revoke all on public.sec_blocks from public, anon, authenticated;

create table if not exists public.sec_rate_hits (bucket text not null, key text not null, at timestamptz not null default now());
create index if not exists sec_rate_hits_idx on public.sec_rate_hits(bucket, key, at);
alter table public.sec_rate_hits enable row level security;
revoke all on public.sec_rate_hits from public, anon, authenticated;

-- ---------- The hash-chained log ----------
create table if not exists public.security_events (
  seq bigint primary key,
  at timestamptz not null default now(),
  kind text not null,
  severity text not null check (severity in ('info', 'low', 'medium', 'high', 'critical')),
  actor uuid,
  business_id uuid,
  ip_hash text,
  ip_mask text,
  country text,
  asn text,
  detail jsonb not null default '{}'::jsonb,
  prev_hash text not null,
  hash text not null
);
create index if not exists security_events_at_idx on public.security_events(at desc);
create index if not exists security_events_src_idx on public.security_events(ip_hash, kind, at);
alter table public.security_events enable row level security;
revoke all on public.security_events from public, anon, authenticated;

create or replace function public.sec_digest(r public.security_events) returns text
language sql stable set search_path = public, extensions as $$
  select encode(extensions.digest(concat_ws('|', r.prev_hash, r.seq::text, to_char(r.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
    r.kind, r.severity, coalesce(r.actor::text, ''), coalesce(r.business_id::text, ''), coalesce(r.ip_hash, ''),
    coalesce(r.country, ''), coalesce(r.asn, ''), r.detail::text), 'sha256'), 'hex')
$$;

create or replace function public.sec_chain() returns trigger
language plpgsql set search_path = public, extensions as $$
declare s bigint; p text;
begin
  perform pg_advisory_xact_lock(884422);
  select seq, hash into s, p from public.security_events order by seq desc limit 1;
  new.seq := coalesce(s, 0) + 1;
  new.prev_hash := coalesce(p, repeat('0', 64));
  new.at := coalesce(new.at, now());
  new.hash := public.sec_digest(new);
  return new;
end $$;
drop trigger if exists sec_chain_trg on public.security_events;
create trigger sec_chain_trg before insert on public.security_events for each row execute function public.sec_chain();

create or replace function public.sec_immutable() returns trigger language plpgsql as $$
begin raise exception 'The security log cannot be changed.'; end $$;
drop trigger if exists sec_immutable_trg on public.security_events;
create trigger sec_immutable_trg before update or delete on public.security_events for each row execute function public.sec_immutable();
drop trigger if exists sec_immutable_trunc on public.security_events;
create trigger sec_immutable_trunc before truncate on public.security_events for each statement execute function public.sec_immutable();

-- ---------- Helpers ----------
-- The caller's address and country, read from the request headers that Supabase's edge adds.
create or replace function public.sec_client() returns jsonb
language plpgsql stable set search_path = public as $$
declare h jsonb; ip text;
begin
  begin h := nullif(current_setting('request.headers', true), '')::jsonb; exception when others then h := null; end;
  if h is null then return jsonb_build_object('ip', null, 'country', null); end if;
  ip := coalesce(nullif(h->>'cf-connecting-ip', ''), nullif(h->>'x-real-ip', ''), nullif(trim(split_part(coalesce(h->>'x-forwarded-for', ''), ',', 1)), ''));
  return jsonb_build_object('ip', left(ip, 64), 'country', nullif(upper(left(coalesce(h->>'cf-ipcountry', ''), 2)), ''));
end $$;

create or replace function public.sec_hash_ip(p_ip text) returns text
language sql stable security definer set search_path = public, extensions as $$
  select case when coalesce(p_ip, '') = '' then null
    else left(encode(extensions.digest((select salt from public.security_config where id) || p_ip, 'sha256'), 'hex'), 20) end
$$;
create or replace function public.sec_hash_text(p_text text) returns text
language sql stable security definer set search_path = public, extensions as $$
  select left(encode(extensions.digest((select salt from public.security_config where id) || lower(trim(coalesce(p_text, ''))), 'sha256'), 'hex'), 20)
$$;
-- Only a masked address is ever stored, for example 102.89.x.x
create or replace function public.sec_mask(p_ip text) returns text language sql immutable as $$
  select case when coalesce(p_ip, '') = '' then null
    when p_ip ~ '^\d+\.\d+\.\d+\.\d+$' then split_part(p_ip, '.', 1) || '.' || split_part(p_ip, '.', 2) || '.x.x'
    when position(':' in p_ip) > 0 then split_part(p_ip, ':', 1) || ':' || split_part(p_ip, ':', 2) || '::'
    else 'unknown' end
$$;

-- Records one event. Used by other functions and by sec_ingest. Not callable from the API.
create or replace function public.sec_log(p_kind text, p_severity text, p_detail jsonb default '{}'::jsonb, p_actor uuid default null,
  p_business uuid default null, p_ip text default null, p_country text default null, p_asn text default null) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare c jsonb := public.sec_client(); ip text := coalesce(nullif(p_ip, ''), c->>'ip'); h text; d jsonb := coalesce(p_detail, '{}'::jsonb);
begin
  h := public.sec_hash_ip(ip);
  -- Flood guard: a noisy source cannot fill the log. After 40 of one kind in a minute the rest are dropped.
  if h is not null and (select count(*) from public.security_events where ip_hash = h and kind = p_kind and at > now() - interval '1 minute') >= 40 then return; end if;
  if (select count(*) from public.security_events where kind = p_kind and at > now() - interval '10 seconds') >= 200 then return; end if;
  if length(d::text) > 1500 then d := jsonb_build_object('truncated', true); end if;
  insert into public.security_events(kind, severity, actor, business_id, ip_hash, ip_mask, country, asn, detail)
  values (left(p_kind, 40), p_severity, p_actor, p_business, h, public.sec_mask(ip), nullif(upper(left(coalesce(nullif(p_country, ''), c->>'country', ''), 2)), ''), left(p_asn, 20), d);
end $$;
revoke all on function public.sec_log(text, text, jsonb, uuid, uuid, text, text, text) from public, anon, authenticated;

-- Fixed-window limiter. Returns false when the limit is reached. Attempts while blocked do not extend the block.
create or replace function public.sec_rate(p_bucket text, p_key text, p_limit int, p_window interval) returns boolean
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if coalesce(p_key, '') = '' then return true; end if;
  select count(*) into n from public.sec_rate_hits where bucket = p_bucket and key = p_key and at > now() - p_window;
  if n >= p_limit then return false; end if;
  insert into public.sec_rate_hits(bucket, key) values (p_bucket, p_key);
  if random() < 0.02 then delete from public.sec_rate_hits where at < now() - interval '1 day'; end if;
  return true;
end $$;
revoke all on function public.sec_rate(text, text, int, interval) from public, anon, authenticated;

-- ---------- Events reported by the website's edge functions (service role only) ----------
create or replace function public.sec_ingest(p_kind text, p_ip text, p_country text, p_asn text, p_actor uuid, p_detail jsonb, p_target text default null) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare sev text; d jsonb := coalesce(p_detail, '{}'::jsonb); h text := public.sec_hash_ip(p_ip); th text; admin_hit boolean := false; burst boolean := false; extra boolean := false;
begin
  if p_kind not in ('auth.fail', 'admin.login', 'admin.denied', 'csp.violation', 'blocked.request', 'api.abuse') then return; end if;
  sev := case p_kind when 'admin.login' then 'info' when 'auth.fail' then 'low' when 'csp.violation' then 'medium' when 'blocked.request' then 'medium' when 'api.abuse' then 'medium' else 'high' end;
  if p_kind = 'auth.fail' then
    if coalesce(p_target, '') <> '' then
      th := public.sec_hash_text(p_target);
      admin_hit := exists (select 1 from public.platform_admins a join auth.users u on u.id = a.user_id where public.sec_hash_text(u.email) = th);
      d := d || jsonb_build_object('target', th);
    end if;
    burst := h is not null and (select count(*) from public.security_events where kind = 'auth.fail' and ip_hash = h and at > now() - interval '10 minutes') >= 4;
    if admin_hit then d := d || '{"admin_target": true}'::jsonb; sev := 'high'; end if;
    if burst then d := d || '{"burst": true}'::jsonb; sev := 'high'; end if;
  elsif p_kind = 'admin.login' and p_actor is not null and coalesce(p_country, '') <> '' then
    -- First sign-in from a country this admin has not used before is worth a look.
    extra := exists (select 1 from public.security_events where actor = p_actor and kind = 'admin.login')
             and not exists (select 1 from public.security_events where actor = p_actor and kind = 'admin.login' and country = upper(left(p_country, 2)));
  end if;
  perform public.sec_log(p_kind, sev, d, p_actor, null, p_ip, p_country, p_asn);
  if extra then perform public.sec_log('admin.newgeo', 'high', jsonb_build_object('country', upper(left(p_country, 2))), p_actor, null, p_ip, p_country, p_asn); end if;
end $$;
revoke all on function public.sec_ingest(text, text, text, text, uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.sec_ingest(text, text, text, text, uuid, jsonb, text) to service_role;

-- What the edge needs to enforce the blocklist: the salt, blocked sources and any admin country restriction.
create or replace function public.sec_edge_config() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'salt', (select salt from public.security_config where id),
    'blocked', (select coalesce(jsonb_agg(ip_hash), '[]'::jsonb) from public.sec_blocks where expires_at is null or expires_at > now()),
    'admin_countries', coalesce((select value from public.platform_settings where key = 'admin_allowed_countries'), '[]'::jsonb))
$$;
revoke all on function public.sec_edge_config() from public, anon, authenticated;
grant execute on function public.sec_edge_config() to service_role;

-- ---------- Admin audit entries now also go into the hash chain ----------
create or replace function public.admin_audit(p_action text, p_target text, p_detail jsonb default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.admin_log(admin_id, admin_email, action, target, detail)
  values (auth.uid(), (select email from auth.users where id = auth.uid()), p_action, p_target, p_detail);
  perform public.sec_log('admin.action', 'info', jsonb_build_object('action', left(p_action, 60), 'target', left(coalesce(p_target, ''), 80)), auth.uid());
end $$;
revoke all on function public.admin_audit(text, text, jsonb) from public, anon, authenticated;

-- ---------- Two-step verification for admins, enforced on the server ----------
-- Off until you turn it on in Admin, Security. You can only turn it on while signed in with your authenticator code, so you cannot lock yourself out.
insert into public.platform_settings(key, value) values ('admin_mfa_required', 'false'::jsonb) on conflict (key) do nothing;
insert into public.platform_settings(key, value) values ('admin_allowed_countries', '[]'::jsonb) on conflict (key) do nothing;

create or replace function public.require_admin() returns void
language plpgsql stable security definer set search_path = public as $$
declare need boolean;
begin
  if auth.uid() is null or not public.is_platform_admin() then raise exception 'Admins only.'; end if;
  select coalesce((value #>> '{}')::boolean, false) into need from public.platform_settings where key = 'admin_mfa_required';
  if need and coalesce(auth.jwt() ->> 'aal', 'aal1') <> 'aal2' then raise exception 'Two-step verification is required for admins.'; end if;
end $$;

-- Callable before the second step, so the sign-in screen knows whether to ask for it.
create or replace function public.admin_mfa_state() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_platform_admin() then return null; end if;
  return jsonb_build_object('required', coalesce((select (value #>> '{}')::boolean from public.platform_settings where key = 'admin_mfa_required'), false),
                            'aal', coalesce(auth.jwt() ->> 'aal', 'aal1'));
end $$;
revoke all on function public.admin_mfa_state() from public, anon;
grant execute on function public.admin_mfa_state() to authenticated;

create or replace function public.admin_set_security_setting(p_key text, p_value jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare ok boolean;
begin
  perform public.require_admin();
  if p_key not in ('admin_mfa_required', 'admin_allowed_countries') then raise exception 'Unknown setting.'; end if;
  if coalesce(auth.jwt() ->> 'aal', 'aal1') <> 'aal2' then raise exception 'Sign in with your authenticator code first. Set up two-step verification in the Security tab.'; end if;
  if p_key = 'admin_mfa_required' and jsonb_typeof(p_value) <> 'boolean' then raise exception 'Value must be true or false.'; end if;
  if p_key = 'admin_allowed_countries' then
    if jsonb_typeof(p_value) <> 'array' or jsonb_array_length(p_value) > 50 then raise exception 'Give a list of up to 50 country codes.'; end if;
    select bool_and(jsonb_typeof(x) = 'string' and (x #>> '{}') ~ '^[A-Z]{2}$') into ok from jsonb_array_elements(p_value) x;
    if coalesce(ok, true) = false then raise exception 'Use two-letter country codes in capitals, for example NG.'; end if;
  end if;
  insert into public.platform_settings(key, value, updated_at) values (p_key, p_value, now())
    on conflict (key) do update set value = excluded.value, updated_at = now();
  perform public.admin_audit('security_setting', p_key, jsonb_build_object('value', p_value));
end $$;
revoke all on function public.admin_set_security_setting(text, jsonb) from public, anon;
grant execute on function public.admin_set_security_setting(text, jsonb) to authenticated;

-- ---------- Threat dashboard data ----------
create or replace function public.admin_security_overview(p_hours int default 24) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare hrs int := least(greatest(coalesce(p_hours, 24), 1), 720); since timestamptz; r jsonb;
begin
  perform public.require_admin();
  since := now() - make_interval(hours => hrs);
  select jsonb_build_object(
    'hours', hrs,
    'events', (select count(*) from public.security_events where at >= since and kind <> 'admin.action' and kind <> 'admin.login'),
    'high', (select count(*) from public.security_events where at >= since and severity in ('high', 'critical')),
    'medium', (select count(*) from public.security_events where at >= since and severity = 'medium'),
    'sources', (select count(distinct ip_hash) from public.security_events where at >= since and severity <> 'info'),
    'countries', (select count(distinct country) from public.security_events where at >= since and severity <> 'info' and country is not null),
    'blocked_now', (select count(*) from public.sec_blocks where expires_at is null or expires_at > now()),
    'by_kind', (select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'n', n, 'high', hi) order by n desc), '[]'::jsonb)
                from (select kind, count(*) n, count(*) filter (where severity in ('high', 'critical')) hi from public.security_events where at >= since and severity <> 'info' group by kind) q),
    'by_country', (select coalesce(jsonb_agg(jsonb_build_object('country', coalesce(country, '??'), 'n', n, 'high', hi, 'sources', src) order by n desc), '[]'::jsonb)
                from (select country, count(*) n, count(*) filter (where severity in ('high', 'critical')) hi, count(distinct ip_hash) src from public.security_events where at >= since and severity <> 'info' group by country order by count(*) desc limit 15) q),
    'by_asn', (select coalesce(jsonb_agg(jsonb_build_object('asn', coalesce(asn, 'unknown'), 'n', n) order by n desc), '[]'::jsonb)
                from (select asn, count(*) n from public.security_events where at >= since and severity <> 'info' group by asn order by count(*) desc limit 8) q),
    'hourly', (select coalesce(jsonb_agg(jsonb_build_object('t', t, 'n', coalesce(x.n, 0), 'high', coalesce(x.hi, 0)) order by t), '[]'::jsonb)
                from generate_series(date_trunc('hour', now()) - make_interval(hours => least(hrs, 48) - 1), date_trunc('hour', now()), interval '1 hour') t
                left join (select date_trunc('hour', at) hh, count(*) n, count(*) filter (where severity in ('high', 'critical')) hi from public.security_events where at >= since and severity <> 'info' group by 1) x on x.hh = t),
    'admin_logins', (select coalesce(jsonb_agg(to_jsonb(l)), '[]'::jsonb) from (
                select e.at, e.country, e.ip_mask, e.asn, u.email from public.security_events e left join auth.users u on u.id = e.actor
                where e.kind = 'admin.login' order by e.seq desc limit 6) l),
    'mfa_required', coalesce((select (value #>> '{}')::boolean from public.platform_settings where key = 'admin_mfa_required'), false),
    'admin_countries', coalesce((select value from public.platform_settings where key = 'admin_allowed_countries'), '[]'::jsonb),
    'log_size', (select count(*) from public.security_events),
    'head', (select hash from public.security_events order by seq desc limit 1)
  ) into r;
  return r;
end $$;

create or replace function public.admin_security_events(p_hours int default 24, p_kind text default '', p_severity text default '', p_limit int default 100) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_admin();
  return (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from (
    select e.seq, e.at, e.kind, e.severity, e.country, e.ip_mask, e.ip_hash, e.asn, e.detail, b.name as business,
      exists (select 1 from public.sec_blocks k where k.ip_hash = e.ip_hash and (k.expires_at is null or k.expires_at > now())) as blocked
    from public.security_events e left join public.businesses b on b.id = e.business_id
    where e.at >= now() - make_interval(hours => least(greatest(coalesce(p_hours, 24), 1), 720))
      and (coalesce(p_kind, '') = '' or e.kind = p_kind)
      and (coalesce(p_severity, '') = '' or e.severity = p_severity)
    order by e.seq desc limit least(greatest(coalesce(p_limit, 100), 1), 300)) x);
end $$;

create or replace function public.admin_security_sources(p_hours int default 24) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_admin();
  return (select coalesce(jsonb_agg(to_jsonb(x) order by x.high desc, x.n desc), '[]'::jsonb) from (
    select e.ip_hash, max(e.ip_mask) as ip_mask, max(e.country) as country, max(e.asn) as asn, count(*) as n,
      count(*) filter (where e.severity in ('high', 'critical')) as high, max(e.at) as last_seen, array_agg(distinct e.kind) as kinds,
      exists (select 1 from public.sec_blocks k where k.ip_hash = e.ip_hash and (k.expires_at is null or k.expires_at > now())) as blocked
    from public.security_events e
    where e.at >= now() - make_interval(hours => least(greatest(coalesce(p_hours, 24), 1), 720)) and e.ip_hash is not null and e.severity <> 'info'
    group by e.ip_hash order by count(*) desc limit 40) x);
end $$;

create or replace function public.admin_block_source(p_ip_hash text, p_reason text default '', p_hours int default 0) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  if coalesce(p_ip_hash, '') !~ '^[0-9a-f]{20}$' then raise exception 'Not a valid source.'; end if;
  insert into public.sec_blocks(ip_hash, reason, created_by, expires_at)
  values (p_ip_hash, left(coalesce(p_reason, ''), 200), auth.uid(), case when coalesce(p_hours, 0) > 0 then now() + make_interval(hours => least(p_hours, 8760)) else null end)
  on conflict (ip_hash) do update set reason = excluded.reason, created_by = excluded.created_by, created_at = now(), expires_at = excluded.expires_at;
  perform public.admin_audit('block_source', p_ip_hash, jsonb_build_object('hours', p_hours));
end $$;
create or replace function public.admin_unblock_source(p_ip_hash text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_admin();
  delete from public.sec_blocks where ip_hash = p_ip_hash;
  perform public.admin_audit('unblock_source', p_ip_hash, null);
end $$;

-- Walks the whole chain and recomputes every hash. If anything was altered, it says where.
create or replace function public.admin_verify_chain() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r public.security_events; prev text := repeat('0', 64); n bigint := 0; bad bigint; want bigint := 1;
begin
  perform public.require_admin();
  for r in select * from public.security_events order by seq loop
    if r.seq <> want or r.prev_hash <> prev or r.hash <> public.sec_digest(r) then bad := r.seq; exit; end if;
    n := n + 1; prev := r.hash; want := want + 1;
  end loop;
  return jsonb_build_object('ok', bad is null, 'checked', n, 'broken_at', bad, 'head', prev, 'at', now());
end $$;

do $$
declare f text;
begin
  foreach f in array array['admin_security_overview(int)', 'admin_security_events(int,text,text,int)', 'admin_security_sources(int)',
    'admin_block_source(text,text,int)', 'admin_unblock_source(text)', 'admin_verify_chain()']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- ---------- Close the gaps on the public endpoints ----------
-- Starting a call: limits by network address (a caller cannot change that the way they can change a client key).
create or replace function public.start_call(p_slug text, p_source text, p_referrer text, p_consent boolean, p_client_key text)
returns uuid language plpgsql security definer set search_path = public as $$
declare b public.businesses%rowtype; cid uuid; c jsonb := public.sec_client(); iph text := public.sec_hash_ip(public.sec_client() ->> 'ip');
begin
  select * into b from public.businesses where slug = lower(trim(p_slug));
  if not found then raise exception 'This call line does not exist.'; end if;
  if b.suspended then raise exception 'This call line is not available right now.'; end if;
  if not public.sec_rate('call_ip', iph, 15, interval '10 minutes') or not public.sec_rate('call_ip_biz', coalesce(iph, '') || b.id::text, 6, interval '10 minutes') then
    perform public.sec_log('rate.call', 'medium', jsonb_build_object('slug', b.slug), null, b.id);
    return null; -- the app shows "too many attempts"
  end if;
  if p_client_key is not null and (
      select count(*) from public.calls where client_key = p_client_key and created_at > now() - interval '10 minutes') >= 6 then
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

-- Leaving a message.
create or replace function public.leave_message(p_slug text, p_call_id uuid, p_kind text, p_name text, p_phone text, p_body text, p_voice_path text)
returns void language plpgsql security definer set search_path = public as $$
declare b public.businesses%rowtype; iph text := public.sec_hash_ip(public.sec_client() ->> 'ip');
begin
  select * into b from public.businesses where slug = lower(trim(p_slug));
  if not found then raise exception 'This call line does not exist.'; end if;
  if p_kind not in ('voicemail', 'callback') then raise exception 'Invalid message type.'; end if;
  if not public.sec_rate('msg_ip', coalesce(iph, '') || b.id::text, 30, interval '1 hour') then
    perform public.sec_log('rate.message', 'low', jsonb_build_object('slug', b.slug), null, b.id);
    return;
  end if;
  if (select count(*) from public.messages where business_id = b.id and created_at > now() - interval '1 hour') >= 100 then
    raise exception 'This inbox is full for now. Please try again later.';
  end if;
  insert into public.messages(business_id, call_id, kind, name, phone, body, voice_path)
    values (b.id, p_call_id, p_kind, left(p_name, 80), left(p_phone, 30), left(p_body, 1000),
            case when p_voice_path like b.id::text || '/%' then left(p_voice_path, 200) else null end);
end $$;

-- Joining the waitlist: rate limit by address and cap every field so nobody can stuff the table.
create or replace function public.waitlist_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare iph text := public.sec_hash_ip(public.sec_client() ->> 'ip');
begin
  if not public.sec_rate('waitlist_ip', iph, 5, interval '1 hour') then
    perform public.sec_log('rate.waitlist', 'low', '{}'::jsonb);
    return null; -- drop quietly
  end if;
  new.business := left(trim(new.business), 120); new.contact := left(trim(new.contact), 160);
  new.business_type := left(new.business_type, 60); new.team_size := left(new.team_size, 40);
  new.calls_per_week := left(new.calls_per_week, 40); new.budget := left(new.budget, 60); new.src := left(new.src, 60);
  return new;
end $$;
drop trigger if exists waitlist_guard_trg on public.waitlist;
create trigger waitlist_guard_trg before insert on public.waitlist for each row execute function public.waitlist_guard();

-- Lock down the internals. Postgres lets everyone call new functions unless told otherwise.
revoke all on function public.sec_chain(), public.sec_client(), public.sec_digest(public.security_events), public.sec_hash_ip(text),
  public.sec_hash_text(text), public.sec_immutable(), public.sec_mask(text), public.waitlist_guard() from public, anon, authenticated;

-- Upload size limits (anyone can upload a voice message, so keep it small).
update storage.buckets set file_size_limit = 5242880 where id = 'voicemails';
update storage.buckets set file_size_limit = 78643200 where id = 'recordings';

notify pgrst, 'reload schema';

-- ===== migration 010 =====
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

-- ===== migration 011 =====
-- freecall.ng migration 011: one place that blocks page names from being used as call-link names.
-- Covers every way a business can be created or renamed. Safe to re-run.
create or replace function public.block_reserved_slug() returns trigger
language plpgsql as $$
begin
  if new.slug in ('app','api','call','login','admin','www','help','status','privacy','terms','about','contact','security','acceptable-use',
                  'widget','config','index','static','assets','support','billing','pricing','blog','docs','sw','manifest','favicon','robots',
                  'sitemap','vendor','how-to-use','how-it-works','partners','404') then
    raise exception 'That link name is reserved. Please choose another.';
  end if;
  return new;
end $$;
drop trigger if exists businesses_reserved_slug on public.businesses;
create trigger businesses_reserved_slug before insert or update of slug on public.businesses
  for each row execute function public.block_reserved_slug();

-- ===== migration 012 =====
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
