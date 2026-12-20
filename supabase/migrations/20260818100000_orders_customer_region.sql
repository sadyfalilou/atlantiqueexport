-- Région choisie par le client au moment de la commande : Québec, Montréal ou
-- Rive-Sud. Sert à savoir d'où partira le stock. Nullable pour les commandes
-- passées avant ce champ.
alter table public.orders
  add column if not exists customer_region text
  check (customer_region is null or customer_region in ('quebec', 'montreal', 'rive_sud'));
