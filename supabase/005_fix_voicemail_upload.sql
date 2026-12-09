-- Fixes: "new row violates row-level security policy" when a caller leaves a voice note.
-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to re-run.
-- Lets anonymous visitors prove a business exists without reading the businesses table.
create or replace function public.business_exists(p_id text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.businesses b where b.id::text = p_id) $$;
grant execute on function public.business_exists(text) to anon, authenticated;

drop policy if exists vm_insert on storage.objects;
create policy vm_insert on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'voicemails' and public.business_exists((storage.foldername(name))[1]));
