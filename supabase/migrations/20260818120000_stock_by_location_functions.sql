-- Les fonctions de stock travaillent par emplacement.
--
-- Une commande prend son stock à l'emplacement qui la sert : le ramassage à son
-- point de ramassage ; l'expédition vers la région de Québec (code postal en G)
-- à Québec ; tout le reste à Montréal. Le total de `stock_levels` est maintenu
-- en parallèle, pour que les écrans et les contrôles existants restent justes.

create or replace function public.location_id_of(p_code text)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select id from public.stock_locations where code = p_code;
$$;

create or replace function public.location_of_order(p_order_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (
      select case
        when o.fulfillment_method = 'pickup' then
          (select pl.stock_location_id from public.pickup_locations pl where pl.id = o.pickup_location_id)
        when o.fulfillment_method = 'shipping'
             and upper(coalesce(o.delivery_address->>'postalCode', '')) like 'G%' then
          public.location_id_of('QC')
        else
          public.location_id_of('MTL')
      end
      from public.orders o
      where o.id = p_order_id
    ),
    public.location_id_of('MTL')
  );
$$;

-- Réservation : prend sur l'emplacement de la commande (Montréal sans commande).
create or replace function public.reserve_stock(
  p_variant_id uuid,
  p_quantity   integer,
  p_order_id   uuid default null
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_loc       uuid := public.location_of_order(p_order_id);
  v_name      text;
  v_on_hand   integer;
  v_reserved  integer;
begin
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'La quantité à réserver doit être strictement positive' using errcode = '22023';
  end if;
  if not exists (select 1 from public.stock_levels where variant_id = p_variant_id) then
    raise exception 'Variante inconnue : %', p_variant_id using errcode = 'P0002';
  end if;

  insert into public.stock_location_levels (variant_id, location_id)
  values (p_variant_id, v_loc) on conflict do nothing;

  select quantity_on_hand, quantity_reserved into v_on_hand, v_reserved
    from public.stock_location_levels
   where variant_id = p_variant_id and location_id = v_loc
     for update;
  select name into v_name from public.stock_locations where id = v_loc;

  if v_on_hand - v_reserved < p_quantity then
    raise exception 'Stock insuffisant à % : % demandé(s), % disponible(s)',
      v_name, p_quantity, v_on_hand - v_reserved using errcode = 'P0001';
  end if;

  update public.stock_location_levels
     set quantity_reserved = quantity_reserved + p_quantity, updated_at = now()
   where variant_id = p_variant_id and location_id = v_loc;

  update public.stock_levels
     set quantity_reserved = quantity_reserved + p_quantity, updated_at = now()
   where variant_id = p_variant_id;

  insert into public.stock_movements (variant_id, location_id, movement_type, quantity_delta, order_id, actor_id)
  values (p_variant_id, v_loc, 'reservation', -p_quantity, p_order_id, auth.uid());

  return v_on_hand - v_reserved - p_quantity;
end;
$$;

-- Libération : rend la réservation à l'emplacement de la commande.
create or replace function public.release_stock(
  p_variant_id uuid,
  p_quantity   integer,
  p_order_id   uuid default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_loc uuid := public.location_of_order(p_order_id);
begin
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'La quantité à libérer doit être strictement positive' using errcode = '22023';
  end if;
  if not exists (select 1 from public.stock_levels where variant_id = p_variant_id) then
    raise exception 'Variante inconnue : %', p_variant_id using errcode = 'P0002';
  end if;

  insert into public.stock_location_levels (variant_id, location_id)
  values (p_variant_id, v_loc) on conflict do nothing;
  perform 1 from public.stock_location_levels
   where variant_id = p_variant_id and location_id = v_loc for update;

  update public.stock_location_levels
     set quantity_reserved = greatest(0, quantity_reserved - p_quantity), updated_at = now()
   where variant_id = p_variant_id and location_id = v_loc;

  update public.stock_levels
     set quantity_reserved = greatest(0, quantity_reserved - p_quantity), updated_at = now()
   where variant_id = p_variant_id;

  insert into public.stock_movements (variant_id, location_id, movement_type, quantity_delta, order_id, actor_id)
  values (p_variant_id, v_loc, 'release', p_quantity, p_order_id, auth.uid());
end;
$$;

-- Vente : sort de l'emplacement de la commande, en FIFO sur les lots.
create or replace function public.consume_stock(
  p_variant_id uuid,
  p_quantity   integer,
  p_order_id   uuid default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_loc       uuid := public.location_of_order(p_order_id);
  v_name      text;
  v_on_hand   integer;
  v_remaining integer := p_quantity;
  v_lot       record;
  v_take      integer;
begin
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'La quantité vendue doit être strictement positive' using errcode = '22023';
  end if;
  if not exists (select 1 from public.stock_levels where variant_id = p_variant_id) then
    raise exception 'Variante inconnue : %', p_variant_id using errcode = 'P0002';
  end if;

  insert into public.stock_location_levels (variant_id, location_id)
  values (p_variant_id, v_loc) on conflict do nothing;
  select quantity_on_hand into v_on_hand
    from public.stock_location_levels
   where variant_id = p_variant_id and location_id = v_loc
     for update;
  select name into v_name from public.stock_locations where id = v_loc;

  if v_on_hand < p_quantity then
    raise exception 'Stock insuffisant à % pour la vente : % à sortir, % en stock',
      v_name, p_quantity, v_on_hand using errcode = 'P0001';
  end if;

  update public.stock_location_levels
     set quantity_on_hand = quantity_on_hand - p_quantity,
         quantity_reserved = greatest(0, quantity_reserved - p_quantity),
         updated_at = now()
   where variant_id = p_variant_id and location_id = v_loc;

  update public.stock_levels
     set quantity_on_hand = quantity_on_hand - p_quantity,
         quantity_reserved = greatest(0, quantity_reserved - p_quantity),
         updated_at = now()
   where variant_id = p_variant_id;

  for v_lot in
    select id, quantity_on_hand
      from public.inventory_lots
     where variant_id = p_variant_id and quantity_on_hand > 0
     order by expires_at nulls last, received_at, created_at
       for update
  loop
    exit when v_remaining = 0;
    v_take := least(v_lot.quantity_on_hand, v_remaining);
    update public.inventory_lots set quantity_on_hand = quantity_on_hand - v_take where id = v_lot.id;
    insert into public.stock_movements (variant_id, lot_id, location_id, movement_type, quantity_delta, order_id, actor_id)
    values (p_variant_id, v_lot.id, v_loc, 'sale', -v_take, p_order_id, auth.uid());
    v_remaining := v_remaining - v_take;
  end loop;

  if v_remaining > 0 then
    insert into public.stock_movements (variant_id, lot_id, location_id, movement_type, quantity_delta, order_id, actor_id)
    values (p_variant_id, null, v_loc, 'sale', -v_remaining, p_order_id, auth.uid());
  end if;
end;
$$;

-- Saisie à la main (réception, ajustement, perte, retour), à un emplacement.
drop function if exists public.record_stock_movement(uuid, integer, public.movement_type, uuid, text, text, date);

create or replace function public.record_stock_movement(
  p_variant_id     uuid,
  p_quantity_delta integer,
  p_movement_type  public.movement_type,
  p_actor_id       uuid,
  p_reason         text default null,
  p_lot_code       text default null,
  p_expires_at     date default null,
  p_location_id    uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_loc         uuid := coalesce(p_location_id, public.location_id_of('MTL'));
  v_name        text;
  v_on_hand     integer;
  v_reserved    integer;
  v_lot_id      uuid;
  v_movement_id uuid;
begin
  if p_quantity_delta is null or p_quantity_delta = 0 then
    raise exception 'Un mouvement de stock ne peut pas être nul' using errcode = '22023';
  end if;
  if p_movement_type not in ('reception', 'adjustment', 'loss', 'return') then
    raise exception 'Type de mouvement non saisissable à la main : %', p_movement_type using errcode = '22023';
  end if;
  if not exists (select 1 from public.stock_levels where variant_id = p_variant_id) then
    raise exception 'Aucun stock suivi pour ce format' using errcode = '23503';
  end if;

  insert into public.stock_location_levels (variant_id, location_id)
  values (p_variant_id, v_loc) on conflict do nothing;
  select quantity_on_hand, quantity_reserved into v_on_hand, v_reserved
    from public.stock_location_levels
   where variant_id = p_variant_id and location_id = v_loc
     for update;
  select name into v_name from public.stock_locations where id = v_loc;

  if v_on_hand + p_quantity_delta < 0 then
    raise exception 'Retrait de % impossible : il n''y a que % en stock à %',
      abs(p_quantity_delta), v_on_hand, v_name using errcode = '23514';
  end if;
  if v_on_hand + p_quantity_delta < v_reserved then
    raise exception 'Retrait impossible : % unité(s) sont réservées à % pour des commandes en cours',
      v_reserved, v_name using errcode = '23514';
  end if;

  if p_movement_type = 'reception' then
    insert into public.inventory_lots (variant_id, lot_code, expires_at, quantity_received, quantity_on_hand)
    values (p_variant_id, p_lot_code, p_expires_at, p_quantity_delta, p_quantity_delta)
    returning id into v_lot_id;
  end if;

  update public.stock_location_levels
     set quantity_on_hand = quantity_on_hand + p_quantity_delta, updated_at = now()
   where variant_id = p_variant_id and location_id = v_loc;

  update public.stock_levels
     set quantity_on_hand = quantity_on_hand + p_quantity_delta, updated_at = now()
   where variant_id = p_variant_id;

  insert into public.stock_movements (variant_id, lot_id, location_id, movement_type, quantity_delta, actor_id, reason)
  values (p_variant_id, v_lot_id, v_loc, p_movement_type, p_quantity_delta, p_actor_id,
          nullif(btrim(coalesce(p_reason, '')), ''))
  returning id into v_movement_id;

  return v_movement_id;
end;
$$;

grant execute on function public.record_stock_movement(
  uuid, integer, public.movement_type, uuid, text, text, date, uuid
) to service_role;

-- Transfert entre deux emplacements. Le total ne change pas.
create or replace function public.transfer_stock(
  p_variant_id uuid,
  p_quantity   integer,
  p_from       uuid,
  p_to         uuid,
  p_actor_id   uuid,
  p_reason     text default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_on_hand   integer;
  v_reserved  integer;
  v_from_name text;
  v_to_name   text;
begin
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'La quantité à transférer doit être strictement positive' using errcode = '22023';
  end if;
  if p_from = p_to then
    raise exception 'Le transfert doit se faire entre deux emplacements différents' using errcode = '22023';
  end if;

  insert into public.stock_location_levels (variant_id, location_id)
  values (p_variant_id, p_from), (p_variant_id, p_to) on conflict do nothing;

  select quantity_on_hand, quantity_reserved into v_on_hand, v_reserved
    from public.stock_location_levels
   where variant_id = p_variant_id and location_id = p_from
     for update;
  perform 1 from public.stock_location_levels
   where variant_id = p_variant_id and location_id = p_to for update;
  select name into v_from_name from public.stock_locations where id = p_from;
  select name into v_to_name from public.stock_locations where id = p_to;

  if v_on_hand - v_reserved < p_quantity then
    raise exception 'Transfert impossible : % disponible(s) à %, % demandé(s)',
      v_on_hand - v_reserved, v_from_name, p_quantity using errcode = 'P0001';
  end if;

  update public.stock_location_levels
     set quantity_on_hand = quantity_on_hand - p_quantity, updated_at = now()
   where variant_id = p_variant_id and location_id = p_from;
  update public.stock_location_levels
     set quantity_on_hand = quantity_on_hand + p_quantity, updated_at = now()
   where variant_id = p_variant_id and location_id = p_to;

  insert into public.stock_movements (variant_id, location_id, movement_type, quantity_delta, actor_id, reason)
  values
    (p_variant_id, p_from, 'transfer', -p_quantity, p_actor_id, nullif(btrim(coalesce(p_reason, '')), '') || ' → ' || v_to_name),
    (p_variant_id, p_to, 'transfer', p_quantity, p_actor_id, nullif(btrim(coalesce(p_reason, '')), '') || ' ← ' || v_from_name);
end;
$$;

revoke execute on function public.transfer_stock(uuid, integer, uuid, uuid, uuid, text) from public;
grant execute on function public.transfer_stock(uuid, integer, uuid, uuid, uuid, text) to service_role;
revoke execute on function public.location_of_order(uuid) from public;
revoke execute on function public.location_id_of(text) from public;
