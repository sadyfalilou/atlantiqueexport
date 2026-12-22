-- Ville de la commande, modifiable par l'équipe. Elle décide d'où part le stock :
-- Québec prend au stock de Québec, toute autre ville au stock de Montréal.
-- Sans ville renseignée (commandes passées), la règle précédente s'applique :
-- point de ramassage, puis code postal G pour la livraison.

alter table public.orders
  add column if not exists city text
  check (city is null or char_length(btrim(city)) between 2 and 80);

-- L'emplacement d'une commande : la ville enregistrée prime sur le reste.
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
        when o.city is not null then
          case when lower(btrim(o.city)) in ('québec', 'quebec')
               then public.location_id_of('QC')
               else public.location_id_of('MTL')
          end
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

-- Change la ville d'une commande en cours et déplace sa réservation vers le
-- stock de la nouvelle ville. Tout se fait dans une seule transaction : si un
-- format manque à la nouvelle ville, rien n'est modifié.
create or replace function public.set_order_city(p_order_id uuid, p_city text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_status   text;
  v_city     text := btrim(coalesce(p_city, ''));
  v_old_loc  uuid;
  v_new_loc  uuid;
  v_variants uuid[];
  v_qtys     integer[];
  i          integer;
begin
  if char_length(v_city) < 2 or char_length(v_city) > 80 then
    raise exception 'Ville invalide (2 à 80 caractères)' using errcode = '22023';
  end if;

  select status into v_status from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'Commande introuvable' using errcode = 'P0002';
  end if;
  if v_status not in ('new', 'pending_payment', 'paid', 'confirmed', 'preparing', 'ready_for_pickup', 'out_for_delivery') then
    raise exception 'Commande terminée ou annulée : la ville ne se modifie plus' using errcode = '22023';
  end if;

  v_old_loc := public.location_of_order(p_order_id);
  v_new_loc := case when lower(v_city) in ('québec', 'quebec')
                    then public.location_id_of('QC')
                    else public.location_id_of('MTL') end;

  -- Quantités réservées pour la commande, par format (réservations moins libérations).
  select coalesce(array_agg(x.variant_id), '{}'), coalesce(array_agg(x.qty), '{}')
    into v_variants, v_qtys
    from (
      select m.variant_id, (-sum(m.quantity_delta))::integer as qty
        from public.stock_movements m
       where m.order_id = p_order_id
         and m.movement_type in ('reservation', 'release')
       group by m.variant_id
      having -sum(m.quantity_delta) > 0
    ) x;

  if v_old_loc is distinct from v_new_loc then
    for i in 1 .. coalesce(array_length(v_variants, 1), 0) loop
      perform public.release_stock(v_variants[i], v_qtys[i], p_order_id);
    end loop;
  end if;

  update public.orders set city = v_city where id = p_order_id;

  if v_old_loc is distinct from v_new_loc then
    for i in 1 .. coalesce(array_length(v_variants, 1), 0) loop
      perform public.reserve_stock(v_variants[i], v_qtys[i], p_order_id);
    end loop;
  end if;
end;
$$;

revoke execute on function public.set_order_city(uuid, text) from public;
grant execute on function public.set_order_city(uuid, text) to service_role;
