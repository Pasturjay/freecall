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
