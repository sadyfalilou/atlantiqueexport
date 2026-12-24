-- Retour de stock lors d'une baisse d'article sur une commande vendue : le mouvement
-- est rattaché à la commande, pour que l'annulation ne le compte pas deux fois.

-- Modifier les articles d'une commande en cours : quantités, retraits et ajouts.
--
-- Une commande dont le stock est déjà vendu (virement confirmé ou livrée) n'a
-- plus de réservation : un ajout retire le stock tout de suite, un retrait le
-- rend au même emplacement que la vente d'origine.
--
-- Tout se fait dans une seule transaction : si un article n'a plus de stock,
-- rien n'est modifié. Les réservations suivent les écarts (réserver pour une
-- hausse, libérer pour une baisse), les lignes existantes gardent leur prix
-- d'origine, et le total est recalculé. Le montant déjà payé n'est pas touché :
-- l'écart est renvoyé à l'appelant pour qu'il le règle lui-même.

create or replace function public.replace_order_items(
  p_order_id uuid,
  p_items    jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order     record;
  v_variant   uuid;
  v_current   integer;
  v_wanted    integer;
  v_delta     integer;
  v_unit      integer;
  v_line_id   uuid;
  v_old_total integer;
  v_new_total integer;
  v_paid      integer;
  v_sold      boolean;
  v_loc       uuid;
begin
  select id, status, total_cents, delivery_fee_cents, discount_cents, tax_gst_cents, tax_qst_cents
    into v_order
    from public.orders
   where id = p_order_id
     for update;
  if not found then
    raise exception 'Commande introuvable' using errcode = 'P0002';
  end if;

  if v_order.status not in ('new', 'pending_payment', 'paid', 'confirmed', 'preparing',
                            'ready_for_pickup', 'out_for_delivery') then
    raise exception 'Cette commande ne peut plus être modifiée (statut : %)', v_order.status
      using errcode = '22023';
  end if;

  v_sold := exists (
    select 1 from public.stock_movements
     where order_id = p_order_id and movement_type = 'sale'
  );

  -- Quantités voulues, par format (un même format peut apparaître plusieurs fois : on additionne).
  create temporary table if not exists _wanted (variant_id uuid primary key, quantity integer not null)
    on commit drop;
  delete from _wanted where true;
  insert into _wanted (variant_id, quantity)
  select (value->>'variant_id')::uuid, sum(coalesce((value->>'quantity')::integer, 0))
    from jsonb_array_elements(p_items) value
   group by 1;

  if exists (select 1 from _wanted where quantity < 0) then
    raise exception 'Une quantité ne peut pas être négative' using errcode = '22023';
  end if;
  if exists (
    select 1 from _wanted w
     where w.quantity > 0
       and not exists (select 1 from public.product_variants v where v.id = w.variant_id and v.is_active)
  ) then
    raise exception 'Un des formats choisis n''est pas disponible' using errcode = '22023';
  end if;

  -- 1. Réservations : écart par format, entre ce qui était commandé et ce qui est voulu.
  for v_variant in
    select variant_id from public.order_items
     where order_id = p_order_id and variant_id is not null
    union
    select variant_id from _wanted
  loop
    select coalesce(sum(quantity), 0) into v_current
      from public.order_items
     where order_id = p_order_id and variant_id = v_variant;
    select coalesce((select quantity from _wanted where variant_id = v_variant), 0) into v_wanted;

    v_delta := v_wanted - v_current;
    if v_sold then
      -- Stock déjà vendu : la hausse sort du stock, la baisse y revient.
      if v_delta > 0 then
        perform public.consume_stock(v_variant, v_delta, p_order_id);
      elsif v_delta < 0 then
        select location_id into v_loc
          from public.stock_movements
         where order_id = p_order_id and variant_id = v_variant and movement_type = 'sale'
         order by created_at
         limit 1;
        v_loc := coalesce(v_loc, public.location_of_order(p_order_id));
        -- Écriture directe pour que le retour soit rattaché à la commande.
        update public.stock_location_levels
           set quantity_on_hand = quantity_on_hand - v_delta, updated_at = now()
         where variant_id = v_variant and location_id = v_loc;
        update public.stock_levels
           set quantity_on_hand = quantity_on_hand - v_delta, updated_at = now()
         where variant_id = v_variant;
        insert into public.stock_movements
          (variant_id, location_id, movement_type, quantity_delta, order_id, actor_id, reason)
        values (v_variant, v_loc, 'return', -v_delta, p_order_id, auth.uid(),
                'Article retiré après vente : stock rendu');
      end if;
    elsif v_delta > 0 then
      perform public.reserve_stock(v_variant, v_delta, p_order_id);
    elsif v_delta < 0 then
      perform public.release_stock(v_variant, -v_delta, p_order_id);
    end if;
  end loop;

  -- 2. Lignes : retrait de ce qui n'est plus voulu.
  delete from public.order_items oi
   where oi.order_id = p_order_id
     and oi.variant_id is not null
     and not exists (
       select 1 from _wanted w where w.variant_id = oi.variant_id and w.quantity > 0
     );

  -- 3. Lignes : mise à jour de la quantité, ou ajout d'un nouveau format.
  for v_variant, v_wanted in select variant_id, quantity from _wanted where quantity > 0 loop
    select id, unit_price_cents into v_line_id, v_unit
      from public.order_items
     where order_id = p_order_id and variant_id = v_variant
     order by created_at
     limit 1;

    if found then
      update public.order_items
         set quantity = v_wanted,
             line_total_cents = unit_price_cents * v_wanted
       where id = v_line_id;
    else
      insert into public.order_items
        (order_id, variant_id, product_name_snapshot, sku_snapshot, unit_label_snapshot,
         quantity, unit_price_cents, line_total_cents)
      select p_order_id, v.id, pr.name_fr, v.sku, v.label_fr,
             v_wanted, v.retail_price_cents, v.retail_price_cents * v_wanted
        from public.product_variants v
        join public.products pr on pr.id = v.product_id
       where v.id = v_variant;
    end if;
  end loop;

  -- 4. Total recalculé, avec les frais, remises et taxes existants.
  v_old_total := v_order.total_cents;
  select coalesce(sum(line_total_cents), 0) into v_new_total
    from public.order_items where order_id = p_order_id;

  update public.orders
     set subtotal_cents = v_new_total,
         total_cents = v_new_total + delivery_fee_cents - discount_cents + tax_gst_cents + tax_qst_cents
   where id = p_order_id
  returning total_cents into v_new_total;

  select coalesce(sum(amount_cents), 0) into v_paid
    from public.payments
   where order_id = p_order_id and status = 'paid';

  return jsonb_build_object('old_total', v_old_total, 'new_total', v_new_total, 'paid', v_paid);
end;
$$;

revoke execute on function public.replace_order_items(uuid, jsonb) from public;
