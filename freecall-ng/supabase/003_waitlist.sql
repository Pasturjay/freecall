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
