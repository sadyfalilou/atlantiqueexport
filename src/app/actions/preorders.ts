"use server";

import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { queueAdminPreorderEmail } from "@/lib/resend/order-emails";
import {
  isPlausibleFullName,
  isPreorderable,
  MAX_PREORDER_QUANTITY,
  MIN_FILL_MILLISECONDS,
} from "@/lib/catalog/preorder";

/**
 * Demande de précommande, déposée par un visiteur sur la fiche d'un produit
 * annoncé « en arrivage » ou « en précommande ». Aucun prix, aucun paiement :
 * on enregistre les coordonnées et la quantité, l'équipe reprend contact.
 */

export type PreorderState = {
  status: "idle" | "saved" | "error";
  /** Code d'erreur, traduit côté interface. */
  code?: "invalid" | "name" | "unavailable" | "failed";
};

const preorderInput = z.object({
  productId: z.uuid(),
  variantId: z.uuid(),
  customerName: z
    .string()
    .trim()
    .min(2)
    .max(120)
    .refine(isPlausibleFullName, "name"),
  // Courriel facultatif ; téléphone obligatoire, pour reprendre contact.
  email: z.union([z.literal(""), z.email().max(254)]).optional(),
  phone: z.string().trim().min(7, "phone").max(30),
  quantity: z.coerce.number().int().min(1).max(MAX_PREORDER_QUANTITY),
  // Champs anti-spam : `website` doit rester vide (les robots le remplissent),
  // `startedAt` indique quand le formulaire a été affiché.
  website: z.string().max(200).optional(),
  startedAt: z.coerce.number().optional(),
  note: z.string().trim().max(500).optional(),
  locale: z.enum(["fr", "en"]),
});

export async function submitPreorderAction(
  _previous: PreorderState,
  formData: FormData,
): Promise<PreorderState> {
  const parsed = preorderInput.safeParse({
    productId: formData.get("productId"),
    variantId: formData.get("variantId"),
    customerName: formData.get("customerName") ?? "",
    email: formData.get("email") ?? "",
    phone: formData.get("phone") ?? "",
    quantity: formData.get("quantity") ?? "",
    note: formData.get("note") ?? "",
    locale: formData.get("locale") ?? "fr",
    website: formData.get("website") ?? "",
    startedAt: formData.get("startedAt") ?? undefined,
  });
  if (!parsed.success) {
    const nameIssue = parsed.error.issues.some((issue) => issue.message === "name");
    return { status: "error", code: nameIssue ? "name" : "invalid" };
  }
  const input = parsed.data;

  // Un robot remplit le champ caché ou envoie trop vite : on fait comme si la
  // demande était reçue, sans rien enregistrer ni prévenir l'équipe.
  const filledHoneypot = (input.website ?? "").trim().length > 0;
  const tooFast =
    input.startedAt === undefined || Date.now() - input.startedAt < MIN_FILL_MILLISECONDS;
  if (filledHoneypot || tooFast) return { status: "saved" };

  const supabase = createAdminClient();

  // Le produit doit être en ligne, annoncé comme précommandable, et le format
  // doit lui appartenir. Le serveur refait ces vérifications : le formulaire
  // ne fait pas foi.
  const { data: product } = await supabase
    .from("products")
    .select("id, availability_status, published_at")
    .eq("id", input.productId)
    .limit(1)
    .maybeSingle();
  if (!product || !product.published_at || !isPreorderable(product.availability_status as string)) {
    return { status: "error", code: "unavailable" };
  }

  const { data: variant } = await supabase
    .from("product_variants")
    .select("id")
    .eq("id", input.variantId)
    .eq("product_id", input.productId)
    .eq("is_active", true)
    .limit(1)
    .maybeSingle();
  if (!variant) return { status: "error", code: "unavailable" };

  const { data: created, error } = await supabase
    .from("preorder_requests")
    .insert({
      product_id: input.productId,
      variant_id: input.variantId,
      customer_name: input.customerName,
      email: input.email ? input.email.toLowerCase() : null,
      phone: input.phone,
      quantity: input.quantity,
      note: input.note || null,
      locale: input.locale,
    })
    .select("id")
    .limit(1);

  if (error || !created?.[0]) {
    console.error("Précommande refusée :", error);
    return { status: "error", code: "failed" };
  }

  await queueAdminPreorderEmail(created[0].id as string);
  return { status: "saved" };
}
