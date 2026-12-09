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
