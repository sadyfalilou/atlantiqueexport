"use server";

import { createAdminClient } from "@/lib/supabase/admin";
import { newsletterSchema } from "@/lib/validation/newsletter";
import { MIN_FILL_MILLISECONDS } from "@/lib/catalog/preorder";

/**
 * Le client n'affiche jamais un texte venu du serveur : l'action renvoie un
 * statut, le composant choisit le message dans la langue courante.
 */
export type NewsletterState = {
  status: "idle" | "invalid" | "accepted" | "error";
};

export async function subscribeToNewsletter(
  _previousState: NewsletterState,
  formData: FormData,
): Promise<NewsletterState> {
  // Champ piège et délai minimum : un robot remplit le champ caché ou envoie
  // le formulaire en une fraction de seconde. On répond « inscrit » sans rien
  // enregistrer ni envoyer de courriel.
  const honeypot = String(formData.get("website") ?? "").trim();
  const startedAt = Number(formData.get("startedAt"));
  const tooFast = !Number.isFinite(startedAt) || Date.now() - startedAt < MIN_FILL_MILLISECONDS;
  if (honeypot !== "" || tooFast) return { status: "accepted" };

  const parsed = newsletterSchema.safeParse({
    email: formData.get("email"),
    locale: formData.get("locale") ?? "fr",
  });

  if (!parsed.success) {
    return { status: "invalid" };
  }

  const db = createAdminClient();
  const { email, locale } = parsed.data;

  // Vérifie si l'adresse est déjà inscrite
  const { data: existing } = await db
    .from("newsletter_subscribers")
    .select("id")
    .eq("email", email)
    .single();

  if (existing) {
    // Déjà inscrit, accepter silencieusement (évite les énumérations)
    return { status: "accepted" };
  }

  try {
    // Enregistre l'abonnement
    const { error: insertError } = await db.from("newsletter_subscribers").insert({
      email,
      locale,
    });

    if (insertError) {
      console.error("Erreur lors de l'inscription:", insertError);
      return { status: "error" };
    }

    return { status: "accepted" };
  } catch (err) {
    console.error("Erreur lors de la souscription:", err);
    return { status: "error" };
  }
}
