-- Prix de solde, réglé par format. Quand un format est en solde, c'est le prix de
-- solde qui s'applique à la commande, comme au panier. Le prix barré (prix de
-- détail) reste affiché à côté.
alter table public.product_variants
  add column if not exists sale_price_cents integer
    check (sale_price_cents is null or sale_price_cents >= 0),
  add column if not exists is_on_sale boolean not null default false;

create or replace function public.place_order(
  p_cart_id            uuid,
  p_email              text,
  p_phone              text,
  p_locale             text,
  p_method             public.fulfillment_method,
  p_pickup_location_id uuid,
  p_zone_id            uuid,
  p_slot_id            uuid,
  p_address            jsonb,
  p_notes              text,
  p_guest_token        text,
  p_user_id            uuid default null
)
returns table (order_id uuid, order_number text, total_cents integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order_id       uuid;
  v_wholesale      boolean := false;
  v_ship_zone      public.shipping_zones%rowtype;
  v_unit           integer;
  v_order_number   text;
  v_subtotal       integer := 0;
  v_delivery       integer := 0;
  v_total          integer := 0;
  v_zone           public.delivery_zones%rowtype;
  v_slot           public.delivery_slots%rowtype;
  v_line           record;
  v_temperatures   public.temperature_class[];
  v_has_lines      boolean := false;
begin
  -- --- 1. Le panier doit exister et contenir quelque chose ------------------
  if p_cart_id is null then
    raise exception 'Panier introuvable' using errcode = 'P0002';
  end if;

  select array_agg(distinct pr.temperature_class)
    into v_temperatures
  from public.cart_items ci
  join public.product_variants pv on pv.id = ci.variant_id
  join public.products pr on pr.id = pv.product_id
  where ci.cart_id = p_cart_id;

  if v_temperatures is null then
    raise exception 'Le panier est vide' using errcode = 'P0001';
  end if;

  -- --- 2. Le mode de réception doit être compatible -------------------------
  -- Cette vérification existe déjà dans l'interface ; on la refait ici parce
  -- que l'interface peut être contournée, pas la base.
  if p_method = 'shipping' then
    if exists (select 1 from unnest(v_temperatures) t where t <> 'ambient') then
      raise exception 'Expédition impossible : le panier contient des produits à conserver au froid'
        using errcode = 'P0001';
    end if;

  elsif p_method = 'local_delivery' then
    if p_zone_id is null then
      raise exception 'Zone de livraison manquante' using errcode = '22023';
    end if;

    select * into v_zone from public.delivery_zones where id = p_zone_id and is_active;
    if not found then
      raise exception 'Zone de livraison inconnue' using errcode = 'P0002';
    end if;

    if exists (
      select 1 from unnest(v_temperatures) t
      where t <> all (v_zone.allowed_temperature_classes)
    ) then
      raise exception 'Cette zone n''accepte pas certains produits du panier'
        using errcode = 'P0001';
    end if;

  elsif p_method = 'pickup' then
    if p_pickup_location_id is null then
      raise exception 'Point de ramassage manquant' using errcode = '22023';
    end if;
  end if;

  -- --- 3. La commande, d'abord vide ----------------------------------------
  insert into public.orders (
    user_id, guest_token, email, phone, locale, status, payment_status,
    fulfillment_method, pickup_location_id, delivery_zone_id, slot_id,
    delivery_address, delivery_notes, placed_at
  )
  values (
    p_user_id, p_guest_token, lower(trim(p_email)), nullif(trim(p_phone), ''), p_locale,
    'pending_payment', 'pending',
    p_method, p_pickup_location_id, p_zone_id, p_slot_id,
    p_address, nullif(trim(p_notes), ''), now()
  )
  returning id, orders.order_number into v_order_id, v_order_number;

  -- --- 3 bis. Le compte donne-t-il droit au tarif de gros ? -----------------
  -- Lu depuis `p_user_id` et non depuis `auth.uid()` : la fonction est
  -- appelée avec la clé de service, pour laquelle `auth.uid()` est nul. Une
  -- commande sans compte reste au prix de détail.
  if p_user_id is not null then
    select exists (
      select 1 from public.business_accounts
      where profile_id = p_user_id and status = 'approved'
    ) into v_wholesale;
  end if;

  -- --- 4. Les lignes, aux prix relus en base --------------------------------
  -- Le panier ne stocke aucun prix : c'est ici, et seulement ici, que le
  -- montant est établi. Rien de ce que le navigateur a envoyé n'intervient.
  for v_line in
    select ci.variant_id, ci.quantity,
           pv.sku, pv.label_fr, pv.retail_price_cents, pv.wholesale_price_cents,
           case when pv.is_on_sale and pv.sale_price_cents is not null
                then pv.sale_price_cents else pv.retail_price_cents end as list_price_cents,
           pv.net_weight_g,
           pr.name_fr
    from public.cart_items ci
    join public.product_variants pv on pv.id = ci.variant_id
    join public.products pr on pr.id = pv.product_id
    where ci.cart_id = p_cart_id
    order by ci.created_at
  loop
    v_has_lines := true;

    v_unit := case
      when v_wholesale and v_line.wholesale_price_cents is not null
        then least(v_line.wholesale_price_cents, v_line.list_price_cents)
      else v_line.list_price_cents
    end;

    -- Lève une exception si le stock ne suffit pas : toute la commande est
    -- alors annulée, réservations comprises.
    perform public.reserve_stock(v_line.variant_id, v_line.quantity, v_order_id);

    insert into public.order_items (
      order_id, variant_id, product_name_snapshot, sku_snapshot,
      unit_label_snapshot, quantity, unit_price_cents, estimated_weight_g,
      line_total_cents
    )
    values (
      v_order_id, v_line.variant_id, v_line.name_fr, v_line.sku,
      v_line.label_fr, v_line.quantity, v_unit,
      v_line.net_weight_g,
      v_unit * v_line.quantity
    );

    v_subtotal := v_subtotal + v_unit * v_line.quantity;
  end loop;

  if not v_has_lines then
    raise exception 'Le panier est vide' using errcode = 'P0001';
  end if;

  -- --- 5. Frais de livraison ------------------------------------------------
  if p_method = 'local_delivery' then
    if v_subtotal < v_zone.min_order_cents then
      raise exception 'Montant minimum de % $ non atteint pour cette zone',
        round(v_zone.min_order_cents / 100.0, 2) using errcode = 'P0001';
    end if;

    if v_zone.free_shipping_threshold_cents is not null
       and v_subtotal >= v_zone.free_shipping_threshold_cents then
      v_delivery := 0;
    else
      v_delivery := v_zone.fee_cents;
    end if;

  elsif p_method = 'shipping' then
    select * into v_ship_zone
    from public.find_shipping_zone(
      p_address->>'country',
      p_address->>'province'
    );

    if v_ship_zone.id is null then
      raise exception 'Nous n''expédions pas encore à cette destination'
        using errcode = 'P0001';
    end if;

    if v_ship_zone.free_threshold_cents is not null
       and v_subtotal >= v_ship_zone.free_threshold_cents then
      v_delivery := 0;
    else
      v_delivery := v_ship_zone.fee_cents;
    end if;
  end if;

  v_total := v_subtotal + v_delivery;

  -- --- 6. Créneau -----------------------------------------------------------
  if p_slot_id is not null then
    select * into v_slot from public.delivery_slots where id = p_slot_id;
    if not found then
      raise exception 'Créneau inconnu' using errcode = 'P0002';
    end if;
    if v_slot.method <> p_method then
      raise exception 'Ce créneau ne correspond pas au mode choisi' using errcode = 'P0001';
    end if;

    -- Lève une exception si le créneau est complet.
    perform public.book_delivery_slot(p_slot_id);
  end if;

  -- --- 7. Montants et vidage du panier --------------------------------------
  update public.orders
  set subtotal_cents = v_subtotal,
      delivery_fee_cents = v_delivery,
      total_cents = v_total
  where id = v_order_id;

  delete from public.cart_items where cart_id = p_cart_id;

  return query select v_order_id, v_order_number, v_total;
end;
$$;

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
             v_wanted,
             case when v.is_on_sale and v.sale_price_cents is not null then v.sale_price_cents else v.retail_price_cents end,
             (case when v.is_on_sale and v.sale_price_cents is not null then v.sale_price_cents else v.retail_price_cents end) * v_wanted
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
