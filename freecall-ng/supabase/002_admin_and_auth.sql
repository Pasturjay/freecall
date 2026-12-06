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
