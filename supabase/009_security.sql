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
