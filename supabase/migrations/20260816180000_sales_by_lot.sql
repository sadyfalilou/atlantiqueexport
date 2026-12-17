-- Une vente prélève dans les lots du format, du plus proche de la péremption
-- au plus loin (FIFO). Chaque prélèvement est écrit avec son lot, pour savoir
-- ensuite ce que chaque arrivage a rapporté. Le stock saisi sans lot (sans
-- historique de réception) reste décompté, sans lot.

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
  v_remaining integer := p_quantity;
  v_lot       record;
  v_take      integer;
begin
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'La quantité vendue doit être strictement positive'
      using errcode = '22023';
  end if;

  update public.stock_levels
  set quantity_on_hand  = quantity_on_hand - p_quantity,
      quantity_reserved = greatest(0, quantity_reserved - p_quantity),
      updated_at = now()
  where variant_id = p_variant_id;

  if not found then
    raise exception 'Variante inconnue : %', p_variant_id using errcode = 'P0002';
  end if;

  for v_lot in
    select id, quantity_on_hand
      from public.inventory_lots
     where variant_id = p_variant_id
       and quantity_on_hand > 0
     order by expires_at nulls last, received_at, created_at
       for update
  loop
    exit when v_remaining = 0;
    v_take := least(v_lot.quantity_on_hand, v_remaining);

    update public.inventory_lots
       set quantity_on_hand = quantity_on_hand - v_take
     where id = v_lot.id;

    insert into public.stock_movements
      (variant_id, lot_id, movement_type, quantity_delta, order_id, actor_id)
    values (p_variant_id, v_lot.id, 'sale', -v_take, p_order_id, auth.uid());

    v_remaining := v_remaining - v_take;
  end loop;

  if v_remaining > 0 then
    insert into public.stock_movements
      (variant_id, lot_id, movement_type, quantity_delta, order_id, actor_id)
    values (p_variant_id, null, 'sale', -v_remaining, p_order_id, auth.uid());
  end if;
end;
$$;
