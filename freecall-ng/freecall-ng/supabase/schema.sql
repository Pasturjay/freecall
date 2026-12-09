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
