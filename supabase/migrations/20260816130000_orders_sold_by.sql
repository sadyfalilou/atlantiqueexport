-- Personne qui a vendu la commande, pour le suivi interne.
-- Texte libre : l'équipe n'a pas de liste de vendeurs à référencer.

alter table public.orders
  add column if not exists sold_by text
  check (sold_by is null or char_length(sold_by) between 2 and 120);
