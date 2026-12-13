-- freecall.ng migration 013 (adds for-teams): one place that blocks page names from being used as call-link names.
-- Covers every way a business can be created or renamed. Safe to re-run.
create or replace function public.block_reserved_slug() returns trigger
language plpgsql as $$
begin
  if new.slug in ('app','api','call','login','admin','www','help','status','privacy','terms','about','contact','security','acceptable-use',
                  'widget','config','index','static','assets','support','billing','pricing','blog','docs','sw','manifest','favicon','robots',
                  'sitemap','vendor','how-to-use','for-teams','integrations','workspace','how-it-works','partners','404') then
    raise exception 'That link name is reserved. Please choose another.';
  end if;
  return new;
end $$;
drop trigger if exists businesses_reserved_slug on public.businesses;
create trigger businesses_reserved_slug before insert or update of slug on public.businesses
  for each row execute function public.block_reserved_slug();
