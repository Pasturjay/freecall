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
