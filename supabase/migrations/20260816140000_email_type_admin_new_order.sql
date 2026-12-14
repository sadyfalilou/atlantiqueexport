-- Alerte interne envoyée à l'équipe à chaque nouvelle commande.
alter type public.email_type add value if not exists 'admin_new_order';
