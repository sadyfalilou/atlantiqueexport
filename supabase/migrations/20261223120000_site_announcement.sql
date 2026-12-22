-- Texte de la barre d'annonce, en français, modifiable depuis l'administration
-- (Réglages). Vide : le site reprend le texte d'origine des messages.
alter table public.site_settings
  add column if not exists announcement_fr text
  check (announcement_fr is null or char_length(btrim(announcement_fr)) between 1 and 160);

update public.site_settings
   set announcement_fr = 'Ramassage et livraison locale'
 where id = true;
