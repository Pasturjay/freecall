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
