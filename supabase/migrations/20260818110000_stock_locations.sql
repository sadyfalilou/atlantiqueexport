-- Stock par emplacement : Montréal (MTL) et Québec (QC).
--
-- Le total d'un format reste dans `stock_levels` (somme des emplacements). Le
-- détail par emplacement vit dans `stock_location_levels`. Chaque point de
-- ramassage est rattaché à l'emplacement qui le sert.

create table public.stock_locations (
  id        uuid primary key default gen_random_uuid(),
  code      text not null unique check (code in ('MTL', 'QC')),
  name      text not null,
  is_active boolean not null default true
);

insert into public.stock_locations (code, name) values
  ('MTL', 'Montréal'),
  ('QC', 'Québec')
on conflict (code) do nothing;

create table public.stock_location_levels (
  variant_id         uuid not null references public.product_variants (id) on delete cascade,
  location_id        uuid not null references public.stock_locations (id) on delete cascade,
  quantity_on_hand   integer not null default 0 check (quantity_on_hand >= 0),
  quantity_reserved  integer not null default 0 check (quantity_reserved >= 0),
  updated_at         timestamptz not null default now(),
  primary key (variant_id, location_id),
  constraint location_reserved_within_on_hand check (quantity_reserved <= quantity_on_hand)
);

alter table public.pickup_locations
  add column if not exists stock_location_id uuid references public.stock_locations (id);

update public.pickup_locations
   set stock_location_id = (select id from public.stock_locations where code = 'QC')
 where name ilike '%québec%' or name ilike '%quebec%';

update public.pickup_locations
   set stock_location_id = (select id from public.stock_locations where code = 'MTL')
 where stock_location_id is null;

alter table public.stock_movements
  add column if not exists location_id uuid references public.stock_locations (id);

alter table public.stock_locations enable row level security;
alter table public.stock_location_levels enable row level security;

grant select, insert, update, delete on public.stock_locations to service_role;
grant select, insert, update, delete on public.stock_location_levels to service_role;
