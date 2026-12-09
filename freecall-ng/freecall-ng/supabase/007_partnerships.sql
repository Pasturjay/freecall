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
