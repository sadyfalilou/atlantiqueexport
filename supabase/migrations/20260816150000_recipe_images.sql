-- Photos de recettes.
--
-- Même principe que le bucket `produits` : lecture publique, écriture réservée
-- au serveur (clé de service, après vérification du rôle).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'recettes',
  'recettes',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'image/avif']
)
on conflict (id) do update
  set public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists recettes_public_read on storage.objects;
create policy recettes_public_read on storage.objects
  for select
  to anon, authenticated
  using (bucket_id = 'recettes');
