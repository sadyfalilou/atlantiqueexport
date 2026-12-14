-- Le téléphone devient obligatoire côté formulaire (la base le laisse vide pour
-- les anciennes demandes) ; le courriel devient facultatif.
alter table public.preorder_requests alter column email drop not null;
