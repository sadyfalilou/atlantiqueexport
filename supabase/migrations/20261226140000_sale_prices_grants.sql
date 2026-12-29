-- Le site public lit les prix par colonne : le prix de solde et son drapeau doivent
-- lui être accessibles, comme le prix de détail.
grant select (sale_price_cents, is_on_sale) on public.product_variants to anon, authenticated;
