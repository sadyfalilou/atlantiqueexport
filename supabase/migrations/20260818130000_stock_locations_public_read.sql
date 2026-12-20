-- La disponibilité par emplacement s'affiche sur la fiche produit, comme la
-- disponibilité globale : même règle de lecture publique.
grant select on public.stock_locations to anon, authenticated;
grant select on public.stock_location_levels to anon, authenticated;

create policy stock_locations_public_read on public.stock_locations
  for select to anon, authenticated using (true);

create policy stock_location_levels_public_read on public.stock_location_levels
  for select to anon, authenticated using (true);
