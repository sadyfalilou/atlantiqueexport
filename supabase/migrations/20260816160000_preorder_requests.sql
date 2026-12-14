-- Demandes de précommande, pour les produits annoncés « en arrivage » ou
-- « en précommande ». Aucun paiement ni prix ici : l'équipe reprend contact
-- une fois le prix et la date d'arrivée fixés.
--
-- Lecture et écriture réservées au serveur (clé de service). Aucune politique
-- RLS : ni `anon` ni `authenticated` n'y ont accès.

create table public.preorder_requests (
  id           uuid primary key default gen_random_uuid(),
  product_id   uuid not null references public.products (id) on delete cascade,
  variant_id   uuid not null references public.product_variants (id) on delete cascade,
  customer_name text not null check (char_length(customer_name) between 2 and 120),
  email        text not null check (char_length(email) between 3 and 254),
  phone        text check (phone is null or char_length(phone) <= 30),
  quantity     integer not null check (quantity between 1 and 50),
  note         text check (note is null or char_length(note) <= 500),
  locale       text not null default 'fr' check (locale in ('fr', 'en')),
  status       text not null default 'new' check (status in ('new', 'contacted', 'closed')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index preorder_requests_product_idx on public.preorder_requests (product_id, created_at desc);
create index preorder_requests_status_idx on public.preorder_requests (status, created_at desc);

create trigger preorder_requests_touch_updated_at
  before update on public.preorder_requests
  for each row execute function public.touch_updated_at();

alter table public.preorder_requests enable row level security;

grant select, insert, update, delete on public.preorder_requests to service_role;

-- Alerte interne envoyée à l'équipe à chaque demande de précommande.
alter type public.email_type add value if not exists 'admin_preorder';
