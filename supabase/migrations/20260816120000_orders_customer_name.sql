-- Nom du client, saisi au moment de la commande.
--
-- Il ne vivait que dans `delivery_address`, qui n'existe pas pour un ramassage :
-- l'administration affichait donc « Non renseigné » pour presque toutes les
-- commandes, alors que le formulaire demande bien le nom à tout le monde.
-- Une colonne dédiée le garde quel que soit le mode de réception.

alter table public.orders
  add column if not exists customer_name text
  check (customer_name is null or char_length(customer_name) between 2 and 120);
