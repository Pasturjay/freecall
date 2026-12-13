-- freecall.ng migration 014: integrations (webhooks, Zapier, Make, Zendesk, Freshdesk, Notion, monday.com).
-- Run once in Supabase SQL Editor. Safe to re-run. Needs the pg_net extension (included with Supabase).
create extension if not exists pg_net with schema extensions;
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.integrations (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  kind text not null check (kind in ('webhook','zendesk','freshdesk','notion','monday')),
  name text not null check (char_length(name) between 1 and 60),
  config jsonb not null default '{}'::jsonb,
  events text[] not null default '{call.ended,call.abandoned,message.created}',
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists integrations_business_idx on public.integrations(business_id);
alter table public.integrations enable row level security;
drop policy if exists integ_all on public.integrations;
create policy integ_all on public.integrations for all to authenticated
  using (public.is_manager(business_id)) with check (public.is_manager(business_id));

-- Validate settings so nobody can point a connector at an arbitrary address (only https webhooks, or known vendor subdomains).
create or replace function public.integ_validate() returns trigger language plpgsql as $$
declare c jsonb := new.config;
begin
  if (select count(*) from public.integrations where business_id = new.business_id and id <> new.id) >= 10 then
    raise exception 'You can connect up to 10 integrations.'; end if;
  if new.events is null or cardinality(new.events) = 0
     or exists (select 1 from unnest(new.events) e where e not in ('call.waiting','call.answered','call.ended','call.abandoned','call.rated','message.created')) then
    raise exception 'Choose at least one valid event.'; end if;
  if new.kind = 'webhook' and coalesce(c->>'url','') !~ '^https://[A-Za-z0-9.-]+(:[0-9]+)?(/[^ ]*)?$' then
    raise exception 'Webhook address must start with https://'; end if;
  if new.kind = 'zendesk' and (coalesce(c->>'subdomain','') !~ '^[a-z0-9-]{2,40}$' or coalesce(c->>'email','') = '' or coalesce(c->>'token','') = '') then
    raise exception 'Zendesk needs subdomain, agent email and API token.'; end if;
  if new.kind = 'freshdesk' and (coalesce(c->>'domain','') !~ '^[a-z0-9-]{2,40}$' or coalesce(c->>'api_key','') = '') then
    raise exception 'Freshdesk needs your domain name and API key.'; end if;
  if new.kind = 'notion' and (coalesce(c->>'token','') = '' or coalesce(c->>'database_id','') !~ '^[0-9a-fA-F-]{32,36}$') then
    raise exception 'Notion needs an integration token and a database ID.'; end if;
  if new.kind = 'monday' and (coalesce(c->>'token','') = '' or coalesce(c->>'board_id','') !~ '^[0-9]{3,20}$') then
    raise exception 'monday.com needs an API token and a numeric board ID.'; end if;
  return new;
end $$;
drop trigger if exists integ_validate_t on public.integrations;
create trigger integ_validate_t before insert or update on public.integrations for each row execute function public.integ_validate();

-- Sends one event to one integration, in the format that tool expects.
create or replace function public.fc_send(r public.integrations, ev text, d jsonb) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare b record; subj text; txt text; c jsonb := r.config; env jsonb; auth text;
begin
  select id, name, slug into b from public.businesses where id = r.business_id;
  subj := case ev
    when 'message.created' then initcap(coalesce(d->>'kind','message')) || ' from ' || coalesce(nullif(d->>'name',''),'a caller') || ' (' || b.name || ')'
    when 'call.abandoned' then 'Missed call: caller left the queue (' || b.name || ')'
    when 'call.ended' then 'Call completed (' || b.name || ')'
    when 'call.answered' then 'Call answered (' || b.name || ')'
    when 'call.rated' then 'Call rated ' || coalesce(d->>'rating','?') || '/5 (' || b.name || ')'
    else 'New caller waiting (' || b.name || ')' end;
  txt := concat_ws(E'\n', 'Event: ' || ev, 'Business: ' || b.name, 'Time: ' || to_char(now() at time zone 'Africa/Lagos','YYYY-MM-DD HH24:MI') || ' (Lagos)',
    case when d ? 'source' then 'Channel: ' || coalesce(d->>'source','direct') end,
    case when d ? 'duration_seconds' then 'Duration: ' || coalesce(d->>'duration_seconds','0') || ' sec' end,
    case when d ? 'wait_seconds' then 'Waited: ' || coalesce(d->>'wait_seconds','0') || ' sec' end,
    case when d->>'rating' is not null then 'Rating: ' || (d->>'rating') || '/5' end,
    case when d->>'name' is not null then 'Name: ' || (d->>'name') end,
    case when d->>'phone' is not null then 'Phone: ' || (d->>'phone') end,
    case when d->>'body' is not null then 'Message: ' || (d->>'body') end);
  env := jsonb_build_object('event', ev, 'sent_at', now(), 'business', jsonb_build_object('id', b.id, 'name', b.name, 'slug', b.slug), 'data', d);
  if r.kind = 'webhook' then
    perform net.http_post(url := c->>'url', body := env,
      headers := jsonb_build_object('Content-Type','application/json','X-Freecall-Event',ev) ||
                 case when coalesce(c->>'secret','') <> '' then jsonb_build_object('X-Freecall-Secret', c->>'secret') else '{}'::jsonb end);
  elsif r.kind = 'zendesk' then
    auth := replace(encode(convert_to((c->>'email') || '/token:' || (c->>'token'), 'utf8'), 'base64'), E'\n', '');
    perform net.http_post(url := 'https://' || (c->>'subdomain') || '.zendesk.com/api/v2/tickets.json',
      body := jsonb_build_object('ticket', jsonb_build_object('subject', subj, 'comment', jsonb_build_object('body', txt), 'tags', jsonb_build_array('freecall', replace(ev,'.','_')))),
      headers := jsonb_build_object('Content-Type','application/json','Authorization','Basic ' || auth));
  elsif r.kind = 'freshdesk' then
    auth := replace(encode(convert_to((c->>'api_key') || ':X', 'utf8'), 'base64'), E'\n', '');
    perform net.http_post(url := 'https://' || (c->>'domain') || '.freshdesk.com/api/v2/tickets',
      body := jsonb_build_object('subject', subj, 'description', replace(txt, E'\n', '<br>'), 'status', 2, 'priority', 2, 'source', 3,
        'name', coalesce(nullif(d->>'name',''), 'freecall caller'), 'tags', jsonb_build_array('freecall')) ||
        case when coalesce(d->>'phone','') <> '' then jsonb_build_object('phone', d->>'phone') else jsonb_build_object('unique_external_id', coalesce(d->>'id', gen_random_uuid()::text)) end,
      headers := jsonb_build_object('Content-Type','application/json','Authorization','Basic ' || auth));
  elsif r.kind = 'notion' then
    perform net.http_post(url := 'https://api.notion.com/v1/pages',
      body := jsonb_build_object('parent', jsonb_build_object('database_id', c->>'database_id'),
        'properties', jsonb_build_object(coalesce(nullif(c->>'title_property',''),'Name'), jsonb_build_object('title', jsonb_build_array(jsonb_build_object('text', jsonb_build_object('content', subj))))),
        'children', jsonb_build_array(jsonb_build_object('object','block','type','paragraph','paragraph', jsonb_build_object('rich_text', jsonb_build_array(jsonb_build_object('type','text','text', jsonb_build_object('content', left(txt, 1900)))))))),
      headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || (c->>'token'),'Notion-Version','2022-06-28'));
  elsif r.kind = 'monday' then
    perform net.http_post(url := 'https://api.monday.com/v2',
      body := jsonb_build_object('query', 'mutation($b:ID!,$n:String!){create_item(board_id:$b,item_name:$n){id}}', 'variables', jsonb_build_object('b', c->>'board_id', 'n', left(subj, 250))),
      headers := jsonb_build_object('Content-Type','application/json','Authorization', c->>'token'));
  end if;
exception when others then null; -- a failing integration must never break a call
end $$;

create or replace function public.fc_emit(b uuid, ev text, d jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare r public.integrations;
begin
  for r in select * from public.integrations where business_id = b and enabled and ev = any(events) loop
    perform public.fc_send(r, ev, d);
  end loop;
exception when others then null;
end $$;
revoke all on function public.fc_send(public.integrations, text, jsonb) from public, anon, authenticated;
revoke all on function public.fc_emit(uuid, text, jsonb) from public, anon, authenticated;

create or replace function public.integ_calls_t() returns trigger language plpgsql security definer set search_path = public as $$
declare d jsonb; ev text;
begin
  d := jsonb_build_object('id', new.id, 'status', new.status, 'source', new.source, 'referrer', new.referrer, 'created_at', new.created_at, 'answered_at', new.answered_at,
        'ended_at', new.ended_at, 'wait_seconds', new.wait_seconds, 'duration_seconds', new.duration_seconds, 'rating', new.rating, 'recorded', new.recording_path is not null, 'notes', new.notes);
  if tg_op = 'INSERT' then ev := 'call.waiting';
  elsif new.status is distinct from old.status then
    ev := case new.status when 'active' then 'call.answered' when 'ended' then 'call.ended' when 'abandoned' then 'call.abandoned' end;
  elsif new.rating is not null and old.rating is null then ev := 'call.rated';
  end if;
  if ev is not null then perform public.fc_emit(new.business_id, ev, d); end if;
  return new;
exception when others then return new;
end $$;
drop trigger if exists integ_calls_ins on public.calls; drop trigger if exists integ_calls_upd on public.calls;
create trigger integ_calls_ins after insert on public.calls for each row execute function public.integ_calls_t();
create trigger integ_calls_upd after update on public.calls for each row execute function public.integ_calls_t();

create or replace function public.integ_msg_t() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.fc_emit(new.business_id, 'message.created', jsonb_build_object('id', new.id, 'kind', new.kind, 'name', new.name, 'phone', new.phone, 'body', new.body, 'has_voice', new.voice_path is not null, 'call_id', new.call_id, 'created_at', new.created_at));
  return new;
exception when others then return new;
end $$;
drop trigger if exists integ_msg_ins on public.messages;
create trigger integ_msg_ins after insert on public.messages for each row execute function public.integ_msg_t();

-- "Send test" button: sends a sample event to one integration.
create or replace function public.fc_test_integration(i uuid) returns text language plpgsql security definer set search_path = public as $$
declare r public.integrations;
begin
  select * into r from public.integrations where id = i;
  if r.id is null or not public.is_manager(r.business_id) then raise exception 'Not allowed.'; end if;
  perform public.fc_send(r, 'message.created', jsonb_build_object('id', gen_random_uuid(), 'kind', 'callback', 'name', 'Test caller', 'phone', '+2348000000000', 'body', 'This is a test from freecall.ng.', 'has_voice', false));
  return 'Test sent. Check the tool for a new item.';
end $$;
grant execute on function public.fc_test_integration(uuid) to authenticated;
notify pgrst, 'reload schema';
