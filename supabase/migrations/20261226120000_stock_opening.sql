-- Stock de départ par emplacement : le chiffre du fichier d'inventaire de départ.
-- Information seulement : il ne modifie jamais le stock actuel, il sert à
-- comparer ce qui est arrivé et ce qui reste.
alter table public.stock_location_levels
  add column if not exists opening_quantity integer not null default 0
  check (opening_quantity >= 0);
