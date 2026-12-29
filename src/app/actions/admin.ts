"use server";

import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { stockCodeForCity } from "@/lib/admin/order-city";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  createSessionClient,
  getStaffMember,
  hasRole,
  logAdminAction,
} from "@/lib/supabase/auth";
import {
  isNotifiableStatus,
  queueOrderStatusEmail,
  queuePaymentConfirmedEmail,
} from "@/lib/resend/order-emails";
import { isKnownRegion } from "@/lib/regions";
import { queueEmail } from "@/lib/resend";
import { ASSIGNABLE_ROLES } from "@/lib/admin/roles";
import { formatPrice } from "@/lib/utils";

/**
 * Actions de l'administration.
 *
 * Chacune revérifie le rôle de la personne connectée. Le garde du layout
 * protège l'AFFICHAGE des pages ; il ne protège pas les actions, qui sont
 * appelables directement. Sans ce contrôle, connaître l'identifiant d'une
 * commande suffirait à la faire passer en « payée ».
 */

export type SignInState = { status: "idle" | "error"; message?: string };

const credentials = z.object({
  email: z.email(),
  password: z.string().min(8).max(200),
});

export async function signInAction(
  _previous: SignInState,
  formData: FormData,
): Promise<SignInState> {
  const parsed = credentials.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });

  if (!parsed.success) {
    return { status: "error", message: "Adresse ou mot de passe invalide." };
  }

  const supabase = await createSessionClient();
  const { error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });

  if (error) {
    // Message volontairement identique pour un compte inexistant et un mot de
    // passe erroné : distinguer les deux révélerait quelles adresses existent.
    return { status: "error", message: "Adresse ou mot de passe invalide." };
  }

  const member = await getStaffMember();
  if (!member) {
    await supabase.auth.signOut();
    return {
      status: "error",
      message: "Ce compte n'a pas accès à l'administration.",
    };
  }

  redirect("/admin");
}

export async function signOutAction(): Promise<void> {
  const supabase = await createSessionClient();
  await supabase.auth.signOut();
  redirect("/admin/connexion");
}

/* -------------------------------------------------------------------------- */
/* Commandes                                                                   */
/* -------------------------------------------------------------------------- */

const orderIdSchema = z.object({ orderId: z.uuid() });

/**
 * Valide un virement Interac reçu.
 *
 * C'est l'action la plus lourde de conséquence de tout l'espace : elle
 * déclare qu'un paiement a été encaissé. Elle est donc réservée aux rôles
 * `super_admin` et `manager`, et journalisée avec l'identité de son auteur.
 */
export async function confirmInteracPaymentAction(formData: FormData): Promise<void> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) return;

  const parsed = orderIdSchema.safeParse({ orderId: formData.get("orderId") });
  if (!parsed.success) return;

  const supabase = createAdminClient();

  const { data: existing } = await supabase
    .from("orders")
    .select("id, order_number, total_cents, payment_status")
    .eq("id", parsed.data.orderId)
    .limit(1);

  const order = existing?.[0];
  if (!order || order.payment_status === "paid") return;

  await supabase.from("payments").insert({
    order_id: order.id,
    provider: "interac",
    payment_type: "full",
    amount_cents: order.total_cents,
    status: "paid",
    confirmed_by: member.userId,
    confirmed_at: new Date().toISOString(),
  });

  await supabase
    .from("orders")
    .update({ payment_status: "paid", status: "confirmed" })
    .eq("id", order.id);

  // Virement reçu : la marchandise est vendue, le stock sort maintenant.
  await sellOrderStock(supabase, order.id);

  await logAdminAction(member.userId, "interac.confirm", "orders", order.id, {
    order_number: order.order_number,
    amount_cents: order.total_cents,
  });

  // Le garde `payment_status === "paid"` plus haut interdit de rejouer cette
  // action : le client ne recevra donc pas deux fois le même accusé.
  await queuePaymentConfirmedEmail(order.id);

  revalidatePath("/admin/commandes");
  revalidatePath(`/admin/commandes/${order.order_number}`);
}

const statusSchema = z.object({
  orderId: z.uuid(),
  status: z.enum([
    "confirmed",
    "preparing",
    "ready_for_pickup",
    "out_for_delivery",
    "delivered",
    "completed",
    "cancelled",
  ]),
});

export type CustomerState = { status: "idle" | "saved" | "error"; message?: string };

const customerInput = z.object({
  orderId: z.uuid(),
  customerName: z.string().trim().min(2, "Le nom doit compter au moins 2 caractères.").max(120),
  email: z.email("Adresse courriel invalide.").max(254),
  notes: z.string().trim().max(1000, "Instructions trop longues (1000 caractères au maximum)."),
  soldBy: z.string().trim().max(120, "Nom trop long (120 caractères au maximum)."),
});

/**
 * Corrige le nom, le courriel et les instructions d'une commande.
 *
 * Le courriel compte : les messages de suivi partent désormais à la nouvelle
 * adresse. La mise à jour n'envoie rien elle-même.
 */
export async function updateOrderCustomerAction(
  _previous: CustomerState,
  formData: FormData,
): Promise<CustomerState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = customerInput.safeParse({
    orderId: formData.get("orderId"),
    customerName: formData.get("customerName") ?? "",
    email: formData.get("email") ?? "",
    notes: formData.get("notes") ?? "",
    soldBy: formData.get("soldBy") ?? "",
  });
  if (!parsed.success) {
    return { status: "error", message: parsed.error.issues[0]?.message ?? "Formulaire incomplet." };
  }
  const input = parsed.data;

  const supabase = createAdminClient();
  const { data: order } = await supabase
    .from("orders")
    .select("order_number, customer_name, email, delivery_notes, sold_by")
    .eq("id", input.orderId)
    .limit(1)
    .maybeSingle();
  if (!order) return { status: "error", message: "Commande introuvable." };

  const email = input.email.toLowerCase();
  const notes = input.notes === "" ? null : input.notes;
  const soldBy = input.soldBy === "" ? null : input.soldBy;
  const changed = [
    input.customerName !== (order.customer_name ?? "") && "nom",
    email !== (order.email as string) && "courriel",
    notes !== ((order.delivery_notes as string | null) ?? null) && "instructions",
    soldBy !== ((order.sold_by as string | null) ?? null) && "vendeur",
  ].filter(Boolean);

  if (changed.length === 0) return { status: "saved", message: "Aucune modification." };

  const { error } = await supabase
    .from("orders")
    .update({ customer_name: input.customerName, email, delivery_notes: notes, sold_by: soldBy })
    .eq("id", input.orderId);
  if (error) {
    console.error("Mise à jour du client refusée :", error);
    return { status: "error", message: "Enregistrement impossible. Réessayez." };
  }

  // Le journal garde les champs modifiés, jamais leurs valeurs : un courriel
  // ou des instructions n'ont rien à faire dans un journal d'audit.
  await logAdminAction(member.userId, "order.customer.update", "orders", input.orderId, {
    fields: changed,
  });
  revalidatePath(`/admin/commandes/${order.order_number}`);
  revalidatePath("/admin/commandes");
  return { status: "saved", message: "Client mis à jour." };
}

const PREORDER_STATUSES = ["new", "contacted", "closed"] as const;

/** Fait avancer une demande de précommande : nouvelle, contactée, close. */
export async function updatePreorderStatusAction(formData: FormData): Promise<void> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) return;

  const parsed = z
    .object({ requestId: z.uuid(), status: z.enum(PREORDER_STATUSES) })
    .safeParse({ requestId: formData.get("requestId"), status: formData.get("status") });
  if (!parsed.success) return;

  const supabase = createAdminClient();
  const { error } = await supabase
    .from("preorder_requests")
    .update({ status: parsed.data.status })
    .eq("id", parsed.data.requestId);
  if (error) {
    console.error("Mise à jour de la précommande refusée :", error);
    return;
  }

  await logAdminAction(member.userId, "preorder.status", "preorder_requests", parsed.data.requestId, {
    status: parsed.data.status,
  });
  revalidatePath("/admin/precommandes");
}

/**
 * Supprime définitivement une demande de précommande. Irréversible : l'interface
 * demande une confirmation avant d'appeler cette action.
 */
export async function deletePreorderAction(formData: FormData): Promise<void> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) return;

  const requestId = formData.get("requestId");
  if (typeof requestId !== "string" || !z.uuid().safeParse(requestId).success) return;

  const supabase = createAdminClient();
  const { error } = await supabase.from("preorder_requests").delete().eq("id", requestId);
  if (error) {
    console.error("Suppression de la précommande refusée :", error);
    return;
  }

  // Le journal garde l'identifiant de la demande, jamais les coordonnées du client.
  await logAdminAction(member.userId, "preorder.delete", "preorder_requests", requestId, {});
  revalidatePath("/admin/precommandes");
}

/**
 * Supprime définitivement une commande annulée, avec ses articles, son
 * historique de statuts et ses paiements. Réservé au super administrateur, et
 * refusé pour une commande encore active : on n'efface pas une commande en cours.
 */
export async function deleteOrderAction(formData: FormData): Promise<void> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin")) return;

  const orderId = formData.get("orderId");
  if (typeof orderId !== "string" || !z.uuid().safeParse(orderId).success) return;

  const supabase = createAdminClient();
  const { data: order } = await supabase
    .from("orders")
    .select("id, order_number, status")
    .eq("id", orderId)
    .limit(1)
    .maybeSingle();
  if (!order || order.status !== "cancelled") return;

  const { error } = await supabase
    .from("orders")
    .delete()
    .eq("id", orderId)
    .eq("status", "cancelled");
  if (error) {
    console.error("Suppression de la commande refusée :", error);
    return;
  }

  // Le journal garde le numéro de commande, jamais les coordonnées du client.
  await logAdminAction(member.userId, "order.delete", "orders", orderId, {
    orderNumber: order.order_number as string,
  });
  revalidatePath("/admin/commandes");
  redirect("/admin/commandes");
}

const SOLD_STATUSES = ["delivered", "completed"];
const RELEASED_STATUSES = ["cancelled", "refunded", "expired"];

/**
 * Met le stock d'une commande à jour selon son nouveau statut :
 * - livrée : la réservation devient une vente (le stock physique baisse) ;
 * - annulée : la réservation est rendue au stock disponible.
 * Sans cela, une commande livrée reste « réservée » pour toujours et le stock
 * affiché est faux.
 */
/** Vrai si le stock de la commande est déjà sorti (paiement confirmé ou livraison). */
async function hasStockSold(
  supabase: ReturnType<typeof createAdminClient>,
  orderId: string,
): Promise<boolean> {
  const { data } = await supabase
    .from("stock_movements")
    .select("id")
    .eq("order_id", orderId)
    .eq("movement_type", "sale")
    .limit(1);
  return (data ?? []).length > 0;
}

/**
 * Retire le stock vendu de chaque article. Appelé à la confirmation du
 * virement : la marchandise est payée, elle ne doit plus apparaître disponible.
 * Sans effet si le stock est déjà sorti, pour ne jamais le retirer deux fois.
 */
async function sellOrderStock(
  supabase: ReturnType<typeof createAdminClient>,
  orderId: string,
): Promise<void> {
  if (await hasStockSold(supabase, orderId)) return;

  const { data: lines } = await supabase
    .from("order_items")
    .select("variant_id, quantity")
    .eq("order_id", orderId);

  for (const line of (lines ?? []) as Array<{ variant_id: string; quantity: number }>) {
    const { error } = await supabase.rpc("consume_stock", {
      p_variant_id: line.variant_id,
      p_quantity: line.quantity,
      p_order_id: orderId,
    });
    if (error) console.error("Vente de stock refusée :", error);
  }
}

/**
 * Rend au stock ce qui était sorti pour une commande annulée après paiement,
 * au même emplacement que la vente d'origine.
 */
async function returnSoldStock(
  supabase: ReturnType<typeof createAdminClient>,
  orderId: string,
  actorId: string,
): Promise<void> {
  // Net vendu par format et emplacement : les ventes sont négatives, et les
  // retours faits lors d'une modification d'articles sont positifs.
  const { data: moves } = await supabase
    .from("stock_movements")
    .select("variant_id, location_id, quantity_delta")
    .eq("order_id", orderId)
    .in("movement_type", ["sale", "return"]);

  const net = new Map<string, { variant_id: string; location_id: string | null; qty: number }>();
  for (const m of (moves ?? []) as Array<{
    variant_id: string;
    location_id: string | null;
    quantity_delta: number;
  }>) {
    const key = `${m.variant_id}|${m.location_id ?? ""}`;
    const entry = net.get(key) ?? { variant_id: m.variant_id, location_id: m.location_id, qty: 0 };
    entry.qty += m.quantity_delta;
    net.set(key, entry);
  }

  for (const entry of net.values()) {
    if (entry.qty >= 0) continue;
    const { error } = await supabase.rpc("record_stock_movement", {
      p_variant_id: entry.variant_id,
      p_quantity_delta: -entry.qty,
      p_movement_type: "return",
      p_actor_id: actorId,
      p_reason: "Commande annulée après paiement : stock rendu",
      p_location_id: entry.location_id,
    });
    if (error) console.error("Retour de stock refusé :", error);
  }
}

/**
 * Met le stock d'une commande à jour selon son nouveau statut :
 * - livrée : sans effet si le stock est déjà sorti au paiement ; sinon il sort ici ;
 * - annulée, remboursée ou expirée : la réservation est rendue, ou le stock
 *   déjà vendu est rendu si le paiement avait été confirmé.
 */
async function settleOrderStock(
  supabase: ReturnType<typeof createAdminClient>,
  orderId: string,
  previous: string | null,
  next: string,
  actorId: string,
): Promise<void> {
  const becomesSold = SOLD_STATUSES.includes(next) && !SOLD_STATUSES.includes(previous ?? "");
  const becomesReleased =
    RELEASED_STATUSES.includes(next) &&
    !SOLD_STATUSES.includes(previous ?? "") &&
    !RELEASED_STATUSES.includes(previous ?? "");
  if (becomesSold) return sellOrderStock(supabase, orderId);
  if (!becomesReleased) return;

  if (await hasStockSold(supabase, orderId)) {
    return returnSoldStock(supabase, orderId, actorId);
  }

  const { data: lines } = await supabase
    .from("order_items")
    .select("variant_id, quantity")
    .eq("order_id", orderId);

  for (const line of (lines ?? []) as Array<{ variant_id: string; quantity: number }>) {
    const { error } = await supabase.rpc("release_stock", {
      p_variant_id: line.variant_id,
      p_quantity: line.quantity,
      p_order_id: orderId,
    });
    if (error) console.error("Mise à jour du stock refusée :", error);
  }
}

export type OrderItemsState = { status: "idle" | "saved" | "error"; message?: string };

const MAX_LINE_QUANTITY = 999;

/** Un nombre entier entre 0 et 999 ; sinon null. Une chaîne vide n'est pas un zéro. */
function parseLineQuantity(raw: FormDataEntryValue | null): number | null {
  if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) return null;
  const value = Number.parseInt(raw.trim(), 10);
  return value <= MAX_LINE_QUANTITY ? value : null;
}

/**
 * Modifie les articles d'une commande en cours : quantités, retraits, ajout.
 * Tout passe par la fonction `replace_order_items`, dans une seule transaction :
 * stock réservé, lignes et total changent ensemble, ou pas du tout. Le montant
 * déjà encaissé n'est pas modifié : l'écart est indiqué pour être réglé à la main.
 */
export async function updateOrderItemsAction(
  _previous: OrderItemsState,
  formData: FormData,
): Promise<OrderItemsState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const orderId = formData.get("orderId");
  if (typeof orderId !== "string" || !z.uuid().safeParse(orderId).success) {
    return { status: "error", message: "Commande inconnue." };
  }

  const supabase = createAdminClient();
  const { data: order } = await supabase
    .from("orders")
    .select("order_number, total_cents")
    .eq("id", orderId)
    .limit(1)
    .maybeSingle();
  if (!order) return { status: "error", message: "Commande introuvable." };

  // Quantités actuelles par format. Un format absent du formulaire garde sa quantité.
  const { data: lines } = await supabase
    .from("order_items")
    .select("variant_id, quantity")
    .eq("order_id", orderId);
  const current = new Map<string, number>();
  for (const line of (lines ?? []) as Array<{ variant_id: string | null; quantity: number }>) {
    if (!line.variant_id) continue;
    current.set(line.variant_id, (current.get(line.variant_id) ?? 0) + line.quantity);
  }

  // Pour chaque article : quantité, suppression, ou changement de format.
  const items = new Map<string, number>();
  const add = (variantId: string, quantity: number) =>
    items.set(variantId, (items.get(variantId) ?? 0) + quantity);
  for (const variantId of [...current.keys()]) {
    const raw = formData.get(`qty_${variantId}`);
    let quantity = current.get(variantId) ?? 0;
    if (raw !== null) {
      const parsed = parseLineQuantity(raw);
      if (parsed === null) return { status: "error", message: "Quantité invalide (un nombre entier de 0 à 999)." };
      quantity = parsed;
    }
    if (formData.get(`remove_${variantId}`) === "on") quantity = 0;

    const target = formData.get(`variant_${variantId}`);
    if (typeof target === "string" && target !== "" && target !== variantId) {
      if (!z.uuid().safeParse(target).success) return { status: "error", message: "Format inconnu." };
      // Changer de format : l'ancien format sort, sa quantité passe sur le nouveau.
      add(variantId, 0);
      add(target, quantity);
    } else {
      add(variantId, quantity);
    }
  }

  // Ajout d'un format, s'il est demandé.
  const addVariant = formData.get("addVariant");
  if (typeof addVariant === "string" && addVariant !== "") {
    if (!z.uuid().safeParse(addVariant).success) return { status: "error", message: "Format inconnu." };
    const addQuantity = parseLineQuantity(formData.get("addQuantity"));
    if (!addQuantity) return { status: "error", message: "Quantité à ajouter invalide." };
    items.set(addVariant, (items.get(addVariant) ?? 0) + addQuantity);
  }

  const payload = [...items.entries()].map(([variant_id, quantity]) => ({ variant_id, quantity }));
  if (!payload.some((item) => item.quantity > 0)) {
    return { status: "error", message: "Une commande doit garder au moins un article." };
  }

  const { data, error } = await supabase.rpc("replace_order_items", {
    p_order_id: orderId,
    p_items: payload,
  });
  if (error) return { status: "error", message: error.message };

  const result = data as { old_total: number; new_total: number; paid: number };
  await logAdminAction(member.userId, "order.items", "orders", orderId, {
    oldTotalCents: result.old_total,
    newTotalCents: result.new_total,
    paidCents: result.paid,
  });

  revalidatePath(`/admin/commandes/${order.order_number}`);
  revalidatePath("/admin/commandes");
  revalidatePath("/admin/ventes");

  const fmt = (cents: number) => formatPrice(cents, "fr");
  const gap = result.new_total - result.paid;
  const balance =
    gap > 0
      ? `Reste à encaisser : ${fmt(gap)}.`
      : gap < 0
        ? `Trop-perçu : ${fmt(-gap)} à rembourser au client.`
        : "Le montant encaissé couvre le nouveau total.";
  return {
    status: "saved",
    message: `Articles enregistrés. Nouveau total : ${fmt(result.new_total)}. Encaissé : ${fmt(result.paid)}. ${balance}`,
  };
}

export async function updateOrderStatusAction(formData: FormData): Promise<void> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager", "picker", "driver")) return;

  const parsed = statusSchema.safeParse({
    orderId: formData.get("orderId"),
    status: formData.get("status"),
  });
  if (!parsed.success) return;

  const supabase = createAdminClient();

  // Lu avant l'écriture, pour le seul journal d'audit : savoir d'où l'on vient
  // vaut mieux que de savoir seulement où l'on va.
  const { data: previous } = await supabase
    .from("orders")
    .select("status")
    .eq("id", parsed.data.orderId)
    .limit(1);

  // Le `neq` fait tout le travail : PostgreSQL ne met à jour la ligne que si
  // elle n'est pas déjà dans ce statut, et ne renvoie donc rien au second
  // appel. Deux clics sur « en préparation », ou deux employés qui cliquent
  // en même temps, n'envoient qu'un seul courriel — ce qu'un contrôle en
  // JavaScript, lu puis écrit en deux temps, ne garantirait pas.
  const { data } = await supabase
    .from("orders")
    .update({ status: parsed.data.status })
    .eq("id", parsed.data.orderId)
    .neq("status", parsed.data.status)
    .select("order_number");

  const changed = data?.[0];
  if (!changed) return;

  await settleOrderStock(
    supabase,
    parsed.data.orderId,
    previous?.[0]?.status ?? null,
    parsed.data.status,
    member.userId,
  );

  await logAdminAction(member.userId, "order.status", "orders", parsed.data.orderId, {
    from: previous?.[0]?.status ?? null,
    to: parsed.data.status,
  });

  if (isNotifiableStatus(parsed.data.status)) {
    await queueOrderStatusEmail(parsed.data.orderId, parsed.data.status);
  }

  revalidatePath("/admin/commandes");
  revalidatePath(`/admin/commandes/${changed.order_number}`);
}

/* -------------------------------------------------------------------------- */
/* Prix et publication                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Convertit un montant saisi en dollars vers des cents entiers.
 * Accepte la virgule comme la point décimal ; une chaîne vide vaut « non
 * renseigné » et non zéro — la distinction compte pour un prix barré.
 */
function parseAmount(value: FormDataEntryValue | null): number | null | undefined {
  if (value === null) return undefined;
  const text = String(value).trim().replace(",", ".");
  if (text === "") return null;
  const parsed = Number.parseFloat(text);
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return Math.round(parsed * 100);
}

export type PricingState = { status: "idle" | "saved" | "error"; message?: string };

/**
 * Enregistre les prix d'un produit, format par format.
 *
 * Dès qu'un prix de détail est saisi, `price_is_provisional` retombe à faux :
 * la valeur cesse d'être une donnée de démonstration. C'est ce drapeau qui
 * conditionne l'ouverture réelle de la boutique.
 */
export async function saveProductPricesAction(
  _previous: PricingState,
  formData: FormData,
): Promise<PricingState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const productId = formData.get("productId");
  if (typeof productId !== "string" || !z.uuid().safeParse(productId).success) {
    return { status: "error", message: "Produit inconnu." };
  }

  const supabase = createAdminClient();
  const { data: variants } = await supabase
    .from("product_variants")
    .select("id, sku")
    .eq("product_id", productId);

  const changes: Array<Record<string, unknown>> = [];

  for (const row of (variants ?? []) as Array<{ id: string; sku: string }>) {
    const retail = parseAmount(formData.get(`retail-${row.id}`));
    const compareAt = parseAmount(formData.get(`compare-${row.id}`));
    const wholesale = parseAmount(formData.get(`wholesale-${row.id}`));
    const sale = parseAmount(formData.get(`sale-${row.id}`));
    const onSale = formData.get(`onsale-${row.id}`) === "on";

    if (retail === undefined || retail === null) {
      return {
        status: "error",
        message: `Prix de détail manquant ou invalide pour ${row.sku}.`,
      };
    }
    if (compareAt === undefined || wholesale === undefined) {
      return { status: "error", message: `Montant invalide pour ${row.sku}.` };
    }
    if (sale === undefined) {
      return { status: "error", message: `Prix de solde invalide pour ${row.sku}.` };
    }
    if (onSale && (sale === null || sale <= 0)) {
      return {
        status: "error",
        message: `${row.sku} est coché en solde : il faut un prix de solde.`,
      };
    }
    if (onSale && sale !== null && sale >= retail) {
      return {
        status: "error",
        message: `Le prix de solde de ${row.sku} doit être plus bas que le prix de vente.`,
      };
    }
    if (compareAt !== null && compareAt <= retail) {
      return {
        status: "error",
        message: `Le prix barré de ${row.sku} doit être supérieur au prix de vente : sinon la réduction affichée serait fausse.`,
      };
    }

    changes.push({
      id: row.id,
      retail_price_cents: retail,
      compare_at_price_cents: compareAt,
      wholesale_price_cents: wholesale,
      sale_price_cents: sale,
      is_on_sale: onSale,
      // Un prix saisi à la main n'est plus une valeur de démonstration.
      price_is_provisional: false,
    });
  }

  for (const change of changes) {
    const { id, ...fields } = change;
    await supabase.from("product_variants").update(fields).eq("id", id as string);
  }

  await logAdminAction(member.userId, "product.prices", "products", productId, {
    variants: changes.length,
  });

  revalidatePath("/admin/produits");
  revalidatePath(`/admin/produits`, "layout");
  return { status: "saved" };
}

export async function togglePublishAction(formData: FormData): Promise<void> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) return;

  const productId = formData.get("productId");
  const publish = formData.get("publish") === "1";
  if (typeof productId !== "string") return;

  const supabase = createAdminClient();
  // Le déclencheur en base refuse de publier un produit dont une variante
  // active attend son prix, sauf si le mode démonstration est actif.
  const { error } = await supabase
    .from("products")
    .update({ published_at: publish ? new Date().toISOString() : null })
    .eq("id", productId);

  if (!error) {
    await logAdminAction(
      member.userId,
      publish ? "product.publish" : "product.unpublish",
      "products",
      productId,
    );
  }

  revalidatePath("/admin/produits");
}

/* -------------------------------------------------------------------------- */
/* Zones de livraison                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Enregistre les tarifs d'une zone de livraison.
 *
 * Ces trois montants gouvernent ce que le client paie et ce qu'il doit
 * atteindre pour commander. Ils sont relus par `place_order` au moment de la
 * commande : modifier une zone n'affecte donc jamais une commande déjà passée,
 * dont les montants sont figés.
 *
 * Les préfixes de codes postaux se saisissent en clair, séparés par des
 * virgules. Ils sont rangés en majuscules et sans espace, parce que c'est
 * ainsi que la zone est retrouvée à partir de l'adresse du client — « h2x »
 * saisi tel quel ne correspondrait à rien.
 */
export async function saveDeliveryZoneAction(
  _previous: TaxonomyState,
  formData: FormData,
): Promise<TaxonomyState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = z
    .object({
      id: z.uuid(),
      name: z.string().trim().min(2).max(120),
      prefixes: z.string().trim().max(500).optional(),
      position: z.string().trim().optional(),
    })
    .safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    return { status: "error", message: "Le nom de la zone est requis." };
  }

  const fee = parseAmount(formData.get("fee"));
  const minOrder = parseAmount(formData.get("minOrder"));
  const freeThreshold = parseAmount(formData.get("freeThreshold"));

  if (fee === undefined || fee === null) {
    return { status: "error", message: "Frais de livraison invalides." };
  }
  if (minOrder === undefined || minOrder === null) {
    return { status: "error", message: "Montant minimum invalide." };
  }
  // Celui-ci accepte le vide : pas de seuil signifie « jamais gratuit ».
  if (freeThreshold === undefined) {
    return { status: "error", message: "Seuil de gratuité invalide." };
  }

  // Un seuil de gratuité sous le minimum de commande serait inatteignable
  // autrement dit : la livraison gratuite ne serait jamais accordée, ou
  // toujours. Dans les deux cas, l'affichage mentirait au client.
  if (freeThreshold !== null && freeThreshold < minOrder) {
    return {
      status: "error",
      message:
        "Le seuil de livraison gratuite ne peut pas être inférieur au montant minimum de commande.",
    };
  }

  const prefixes = (parsed.data.prefixes ?? "")
    .split(",")
    .map((value) => value.trim().toUpperCase().replace(/\s+/g, ""))
    .filter(Boolean);

  const position = Number.parseInt(parsed.data.position || "0", 10);

  const supabase = createAdminClient();
  const { error } = await supabase
    .from("delivery_zones")
    .update({
      name: parsed.data.name,
      postal_prefixes: prefixes,
      fee_cents: fee,
      min_order_cents: minOrder,
      free_shipping_threshold_cents: freeThreshold,
      position: Number.isFinite(position) ? position : 0,
      is_active: formData.get("isActive") === "on",
      updated_at: new Date().toISOString(),
    })
    .eq("id", parsed.data.id);

  if (error) {
    console.error("Modification de la zone refusée :", error);
    return { status: "error", message: "L'enregistrement a échoué." };
  }

  await logAdminAction(member.userId, "delivery_zone.update", "delivery_zones", parsed.data.id, {
    feeCents: fee,
    minOrderCents: minOrder,
    freeThresholdCents: freeThreshold,
  });

  revalidatePath("/admin/livraison");
  revalidatePath("/", "layout");
  return { status: "saved" };
}

/**
 * Crée une zone de livraison.
 *
 * Elle naît **inactive** : une zone dont les codes postaux se chevauchent avec
 * une autre changerait les frais de clients existants dès sa création. On la
 * règle d'abord, on la dessert ensuite.
 */
export async function createDeliveryZoneAction(
  _previous: TaxonomyState,
  formData: FormData,
): Promise<TaxonomyState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = z
    .object({
      name: z.string().trim().min(2).max(120),
      prefixes: z.string().trim().max(500).optional(),
    })
    .safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    return { status: "error", message: "Le nom de la zone est requis." };
  }

  const fee = parseAmount(formData.get("fee"));
  const minOrder = parseAmount(formData.get("minOrder"));

  if (fee === undefined || fee === null) {
    return { status: "error", message: "Frais de livraison invalides." };
  }
  if (minOrder === undefined || minOrder === null) {
    return { status: "error", message: "Montant minimum invalide." };
  }

  const prefixes = (parsed.data.prefixes ?? "")
    .split(",")
    .map((value) => value.trim().toUpperCase().replace(/\s+/g, ""))
    .filter(Boolean);

  if (prefixes.length === 0) {
    return {
      status: "error",
      message: "Indiquez au moins un préfixe de code postal, sinon la zone ne sera jamais retenue.",
    };
  }

  const supabase = createAdminClient();

  // Un préfixe déjà couvert ailleurs rendrait le choix de la zone ambigu : la
  // correspondance retient la première trouvée, et le client paierait un
  // tarif au hasard entre les deux.
  const { data: existing } = await supabase
    .from("delivery_zones")
    .select("name, postal_prefixes");

  const taken = new Map<string, string>();
  for (const row of (existing ?? []) as Array<Record<string, unknown>>) {
    for (const prefix of (row.postal_prefixes as string[] | null) ?? []) {
      taken.set(prefix, row.name as string);
    }
  }

  const clash = prefixes.find((prefix) => taken.has(prefix));
  if (clash) {
    return {
      status: "error",
      message: `Le préfixe ${clash} est déjà desservi par « ${taken.get(clash)} ».`,
    };
  }

  const { data: last } = await supabase
    .from("delivery_zones")
    .select("position")
    .order("position", { ascending: false })
    .limit(1);

  const position = ((last?.[0]?.position as number | undefined) ?? 0) + 1;

  const { error } = await supabase.from("delivery_zones").insert({
    name: parsed.data.name,
    postal_prefixes: prefixes,
    fee_cents: fee,
    min_order_cents: minOrder,
    position,
    is_active: false,
  });

  if (error) {
    console.error("Création de la zone refusée :", error);
    return { status: "error", message: "La création a échoué." };
  }

  await logAdminAction(member.userId, "delivery_zone.create", "delivery_zones", null, {
    name: parsed.data.name,
    prefixes,
  });

  revalidatePath("/admin/livraison");
  return { status: "saved" };
}

/**
 * Zones d'expédition : une destination et son tarif.
 *
 * Distinctes des zones de livraison, qui décrivent un secteur de tournée
 * reconnu au code postal. Une zone d'expédition désigne un pays, parfois
 * quelques provinces ou États, et ne connaît pas de montant minimum : celui-ci
 * existe pour qu'une tournée vaille le déplacement, ce qui n'a pas de sens
 * pour un colis remis à un transporteur.
 *
 * Les codes de région sont validés contre les listes officielles : une faute
 * de frappe ne serait jamais retenue au moment de choisir le tarif, et la
 * commande partirait à un prix inattendu.
 */
function parseRegionCodes(
  raw: string | undefined,
  country: string,
): { codes: string[] } | { error: string } {
  const codes = (raw ?? "")
    .split(",")
    .map((value) => value.trim().toUpperCase())
    .filter(Boolean);

  const unknown = codes.find((code) => !isKnownRegion(country, code));
  if (unknown) {
    return {
      error: `« ${unknown} » n'est pas une province ou un État de ce pays.`,
    };
  }

  return { codes };
}

export async function saveShippingZoneAction(
  _previous: TaxonomyState,
  formData: FormData,
): Promise<TaxonomyState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = z
    .object({
      id: z.uuid().optional().or(z.literal("")),
      name: z.string().trim().min(2).max(120),
      countryCode: z.enum(["CA", "US"]),
      regionCodes: z.string().trim().max(300).optional(),
      position: z.string().trim().optional(),
    })
    .safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    return { status: "error", message: "Nom ou pays manquant." };
  }
  const data = parsed.data;

  const fee = parseAmount(formData.get("fee"));
  const freeThreshold = parseAmount(formData.get("freeThreshold"));

  if (fee === undefined || fee === null) {
    return { status: "error", message: "Frais d'expédition invalides." };
  }
  if (freeThreshold === undefined) {
    return { status: "error", message: "Seuil de gratuité invalide." };
  }

  const regions = parseRegionCodes(data.regionCodes, data.countryCode);
  if ("error" in regions) return { status: "error", message: regions.error };

  const position = Number.parseInt(data.position || "0", 10);
  const values = {
    name: data.name,
    country_code: data.countryCode,
    region_codes: regions.codes,
    fee_cents: fee,
    free_threshold_cents: freeThreshold,
    position: Number.isFinite(position) ? position : 0,
    is_active: formData.get("isActive") === "on",
    updated_at: new Date().toISOString(),
  };

  const supabase = createAdminClient();

  if (data.id) {
    const { error } = await supabase
      .from("shipping_zones")
      .update(values)
      .eq("id", data.id);
    if (error) {
      console.error("Modification de la zone d'expédition refusée :", error);
      return { status: "error", message: "L'enregistrement a échoué." };
    }
    await logAdminAction(member.userId, "shipping_zone.update", "shipping_zones", data.id);
  } else {
    const { error } = await supabase.from("shipping_zones").insert(values);
    if (error) {
      console.error("Création de la zone d'expédition refusée :", error);
      return { status: "error", message: "La création a échoué." };
    }
    await logAdminAction(member.userId, "shipping_zone.create", "shipping_zones", null, {
      name: data.name,
      country: data.countryCode,
    });
  }

  revalidatePath("/admin/livraison");
  revalidatePath("/", "layout");
  return { status: "saved" };
}

/* -------------------------------------------------------------------------- */
/* Ramassage et créneaux                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Enregistre un point de ramassage.
 *
 * L'adresse et les horaires sont rangés en JSON, comme les pose le script de
 * semis. Les horaires restent une note libre : les jours d'ouverture d'une
 * épicerie changent au gré des arrivages, et une grille rigide obligerait à
 * mentir la moitié du temps.
 */
export async function savePickupLocationAction(
  _previous: TaxonomyState,
  formData: FormData,
): Promise<TaxonomyState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = z
    .object({
      id: z.uuid(),
      name: z.string().trim().min(2).max(120),
      line1: z.string().trim().min(2).max(200),
      line2: z.string().trim().max(200).optional(),
      city: z.string().trim().min(2).max(120),
      province: z.string().trim().min(2).max(2),
      postalCode: z.string().trim().max(10).optional(),
      hoursNote: z.string().trim().max(500).optional(),
      instructionsFr: z.string().trim().max(1000).optional(),
      instructionsEn: z.string().trim().max(1000).optional(),
    })
    .safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path?.[0] ?? "");
    return { status: "error", message: `Champ incomplet ou invalide : ${field}.` };
  }
  const data = parsed.data;

  const supabase = createAdminClient();
  const { error } = await supabase
    .from("pickup_locations")
    .update({
      name: data.name,
      address: {
        line1: data.line1,
        line2: data.line2 || null,
        city: data.city,
        province: data.province.toUpperCase(),
        postalCode: (data.postalCode ?? "").toUpperCase().replace(/\s+/g, "") || null,
        country: "CA",
      },
      opening_hours: { note: data.hoursNote || null },
      instructions_fr: data.instructionsFr || null,
      instructions_en: data.instructionsEn || null,
      is_active: formData.get("isActive") === "on",
      updated_at: new Date().toISOString(),
    })
    .eq("id", data.id);

  if (error) {
    console.error("Modification du point de ramassage refusée :", error);
    return { status: "error", message: "L'enregistrement a échoué." };
  }

  await logAdminAction(member.userId, "pickup.update", "pickup_locations", data.id);

  revalidatePath("/admin/livraison");
  revalidatePath("/", "layout");
  return { status: "saved" };
}

/**
 * Crée un point de ramassage.
 *
 * Il naît **actif** — contrairement à une zone d'expédition, qui pourrait
 * chevaucher une autre : un point de ramassage supplémentaire n'enlève rien
 * aux existants, il s'ajoute. Mais il reste invisible du client tant qu'aucun
 * créneau ne lui est rattaché, la page le rappelle.
 */
export async function createPickupLocationAction(
  _previous: TaxonomyState,
  formData: FormData,
): Promise<TaxonomyState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = z
    .object({
      name: z.string().trim().min(2).max(120),
      line1: z.string().trim().min(2).max(200),
      city: z.string().trim().min(2).max(120),
      postalCode: z.string().trim().max(10).optional(),
      hoursNote: z.string().trim().max(500).optional(),
    })
    .safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path?.[0] ?? "");
    return { status: "error", message: `Champ incomplet ou invalide : ${field}.` };
  }
  const data = parsed.data;

  const supabase = createAdminClient();
  const { error } = await supabase.from("pickup_locations").insert({
    name: data.name,
    address: {
      line1: data.line1,
      city: data.city,
      province: "QC",
      postalCode: (data.postalCode ?? "").toUpperCase().replace(/\s+/g, "") || null,
      country: "CA",
    },
    opening_hours: { note: data.hoursNote || null },
    is_active: true,
  });

  if (error) {
    console.error("Création du point de ramassage refusée :", error);
    return { status: "error", message: "La création a échoué." };
  }

  await logAdminAction(member.userId, "pickup.create", "pickup_locations", null, {
    name: data.name,
  });

  revalidatePath("/admin/livraison");
  revalidatePath("/", "layout");
  return { status: "saved" };
}

/**
 * Retire un point de ramassage de la proposition, ou l'y remet.
 *
 * Jamais de suppression : les commandes passées y renvoient, et les créneaux
 * qui lui sont rattachés disparaîtraient en cascade — avec les rendez-vous
 * qu'ils portent.
 */
export async function togglePickupLocationAction(formData: FormData): Promise<void> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) return;

  const locationId = formData.get("locationId");
  const open = formData.get("publish") === "1";
  if (typeof locationId !== "string") return;

  const supabase = createAdminClient();
  const { error } = await supabase
    .from("pickup_locations")
    .update({ is_active: open, updated_at: new Date().toISOString() })
    .eq("id", locationId);

  if (error) {
    console.error("Modification du point de ramassage refusée :", error);
    return;
  }

  await logAdminAction(
    member.userId,
    open ? "pickup.open" : "pickup.close",
    "pickup_locations",
    locationId,
  );

  revalidatePath("/admin/livraison");
  revalidatePath("/", "layout");
}

/**
 * Ouvre des créneaux sur une plage de dates, un par jour.
 *
 * Les créneaux existants ne sont jamais écrasés : un créneau déjà réservé
 * verrait sinon sa capacité ou son horaire changer sous les pieds des clients
 * qui l'ont pris. Les doublons sont comptés et signalés, pas appliqués.
 */
export async function generateSlotsAction(
  _previous: TaxonomyState,
  formData: FormData,
): Promise<TaxonomyState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = z
    .object({
      target: z.string().trim().min(1),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      startTime: z.string().regex(/^\d{2}:\d{2}$/),
      endTime: z.string().regex(/^\d{2}:\d{2}$/),
      capacity: z.string().trim(),
    })
    .safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    return { status: "error", message: "Dates, horaires ou capacité invalides." };
  }
  const data = parsed.data;

  if (data.endTime <= data.startTime) {
    return { status: "error", message: "L'heure de fin doit suivre l'heure de début." };
  }
  if (data.to < data.from) {
    return { status: "error", message: "La date de fin doit suivre la date de début." };
  }

  const capacity = Number.parseInt(data.capacity, 10);
  if (!Number.isInteger(capacity) || capacity <= 0) {
    return { status: "error", message: "La capacité doit être un entier positif." };
  }

  // 62 jours : deux mois d'un coup suffisent, et une plage ouverte par erreur
  // — une année entière — remplirait la table de milliers de lignes.
  const days: string[] = [];
  for (
    let day = new Date(`${data.from}T00:00:00Z`);
    day <= new Date(`${data.to}T00:00:00Z`) && days.length <= 62;
    day.setUTCDate(day.getUTCDate() + 1)
  ) {
    days.push(day.toISOString().slice(0, 10));
  }

  if (days.length > 62) {
    return { status: "error", message: "Plage trop longue : deux mois au maximum." };
  }

  // « pickup:<id> » ou « zone:<id> » : un créneau appartient à l'un ou à
  // l'autre, jamais aux deux, et la base le fait respecter par contrainte.
  const [kind, targetId] = data.target.split(":");
  if ((kind !== "pickup" && kind !== "zone") || !targetId) {
    return { status: "error", message: "Choisissez un point de ramassage ou une zone." };
  }

  const supabase = createAdminClient();

  const { data: existing } = await supabase
    .from("delivery_slots")
    .select("slot_date, start_time")
    .in("slot_date", days)
    .eq(kind === "pickup" ? "pickup_location_id" : "zone_id", targetId);

  const taken = new Set(
    ((existing ?? []) as Array<Record<string, unknown>>).map(
      (row) => `${row.slot_date}T${String(row.start_time).slice(0, 5)}`,
    ),
  );

  const rows = days
    .filter((date) => !taken.has(`${date}T${data.startTime}`))
    .map((date) => ({
      method: kind === "pickup" ? "pickup" : "local_delivery",
      pickup_location_id: kind === "pickup" ? targetId : null,
      zone_id: kind === "zone" ? targetId : null,
      slot_date: date,
      start_time: `${data.startTime}:00`,
      end_time: `${data.endTime}:00`,
      capacity,
      is_active: true,
    }));

  if (rows.length === 0) {
    return {
      status: "error",
      message: "Ces créneaux existent déjà : rien n'a été modifié.",
    };
  }

  const { error } = await supabase.from("delivery_slots").insert(rows);
  if (error) {
    console.error("Ouverture des créneaux refusée :", error);
    return { status: "error", message: "L'ouverture a échoué." };
  }

  await logAdminAction(member.userId, "slots.generate", "delivery_slots", null, {
    count: rows.length,
    from: data.from,
    to: data.to,
  });

  revalidatePath("/admin/livraison");
  revalidatePath("/", "layout");

  const skipped = days.length - rows.length;
  return {
    status: "saved",
    message: `${rows.length} créneau${rows.length > 1 ? "x" : ""} ouvert${
      rows.length > 1 ? "s" : ""
    }${skipped > 0 ? `, ${skipped} déjà existant${skipped > 1 ? "s" : ""} laissé${skipped > 1 ? "s" : ""} intact${skipped > 1 ? "s" : ""}` : ""}.`,
  };
}

/**
 * Ferme un créneau, ou le rouvre.
 *
 * Un créneau déjà réservé n'est jamais supprimé — seulement retiré de la
 * proposition. Les clients qui l'ont pris gardent leur rendez-vous, et c'est à
 * vous de les prévenir si vous ne pouvez pas l'honorer.
 */
export async function toggleSlotAction(formData: FormData): Promise<void> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) return;

  // Le champ s'appelle `publish` : la bascule est le composant partagé des
  // listes, et lui donner un nom par appelant n'apporterait rien.
  const slotId = formData.get("slotId");
  const open = formData.get("publish") === "1";
  if (typeof slotId !== "string") return;

  const supabase = createAdminClient();
  const { error } = await supabase
    .from("delivery_slots")
    .update({ is_active: open })
    .eq("id", slotId);

  if (error) {
    console.error("Modification du créneau refusée :", error);
    return;
  }

  await logAdminAction(
    member.userId,
    open ? "slot.open" : "slot.close",
    "delivery_slots",
    slotId,
  );

  revalidatePath("/admin/livraison");
  revalidatePath("/", "layout");
}

/* -------------------------------------------------------------------------- */
/* Seuils de stock                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Règle le seuil d'alerte d'un format.
 *
 * Le seuil n'est pas une quantité de stock : il ne bouge rien à l'inventaire,
 * il dit seulement à partir de quand le tableau de bord doit s'inquiéter.
 * C'est pourquoi il s'écrit directement, là où toute quantité doit passer par
 * un mouvement daté et motivé.
 */
export async function saveStockThresholdAction(
  _previous: TaxonomyState,
  formData: FormData,
): Promise<TaxonomyState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = z
    .object({ variantId: z.uuid(), threshold: z.string().trim() })
    .safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    return { status: "error", message: "Format inconnu." };
  }

  const threshold = Number.parseInt(parsed.data.threshold, 10);
  if (!Number.isInteger(threshold) || threshold < 0) {
    return { status: "error", message: "Le seuil doit être un nombre entier positif." };
  }

  const supabase = createAdminClient();
  const { error } = await supabase
    .from("stock_levels")
    .update({ low_stock_threshold: threshold })
    .eq("variant_id", parsed.data.variantId);

  if (error) {
    console.error("Modification du seuil refusée :", error);
    return { status: "error", message: "L'enregistrement a échoué." };
  }

  await logAdminAction(
    member.userId,
    "stock.threshold",
    "stock_levels",
    parsed.data.variantId,
    { threshold },
  );

  revalidatePath("/admin/stocks");
  revalidatePath("/admin");
  return { status: "saved" };
}

/* -------------------------------------------------------------------------- */
/* Arrivages                                                                   */
/* -------------------------------------------------------------------------- */

const SHIPMENT_STATUSES = [
  "announced",
  "reservations_open",
  "in_transit",
  "arrived",
  "preparing",
  "available",
  "completed",
  "delayed",
  "cancelled",
] as const;

const shipmentInput = z.object({
  id: z.uuid(),
  titleFr: z.string().trim().min(2).max(200),
  titleEn: z.string().trim().min(2).max(200),
  notesFr: z.string().trim().max(2000).optional(),
  notesEn: z.string().trim().max(2000).optional(),
  originCountry: z.string().trim().max(60).optional(),
  status: z.enum(SHIPMENT_STATUSES),
  etaDate: z.string().trim().max(10).optional(),
  reservationDeadline: z.string().trim().max(10).optional(),
});

/** Champ date vide → `null` en base, plutôt qu'une chaîne que Postgres refuse. */
function toDateOrNull(value: string | undefined): string | null {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

/**
 * Crée l'arrivage, puis ouvre sa fiche.
 *
 * Le code est dérivé de l'année et du titre — « 2026-MADD » — parce qu'il sert
 * d'adresse dans l'administration et se retrouve dans les échanges avec le
 * transitaire : un identifiant aléatoire y serait illisible.
 */
export async function createShipmentAction(
  _previous: TaxonomyState,
  formData: FormData,
): Promise<TaxonomyState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = z
    .object({
      titleFr: z.string().trim().min(2).max(200),
      titleEn: z.string().trim().min(2).max(200),
      originCountry: z.string().trim().max(60).optional(),
    })
    .safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    return { status: "error", message: "Les deux titres sont requis." };
  }

  const base = `${new Date().getFullYear()}-${slugify(parsed.data.titleFr).toUpperCase()}`;
  if (base.length < 6) {
    return { status: "error", message: "Le titre ne donne aucun code valide." };
  }

  const supabase = createAdminClient();

  let code = base;
  for (let attempt = 2; attempt <= 50; attempt += 1) {
    const { data } = await supabase.from("shipments").select("id").eq("code", code).limit(1);
    if (!data?.length) break;
    code = `${base}-${attempt}`;
  }

  const { error } = await supabase.from("shipments").insert({
    code,
    title_fr: parsed.data.titleFr,
    title_en: parsed.data.titleEn,
    origin_country: parsed.data.originCountry || null,
    status: "announced",
    is_published: false,
  });

  if (error) {
    console.error("Création de l'arrivage refusée :", error);
    return { status: "error", message: "La création a échoué." };
  }

  await logAdminAction(member.userId, "shipment.create", "shipments", null, { code });

  revalidatePath("/admin/arrivages");
  redirect(`/admin/arrivages/${code}`);
}

export async function saveShipmentAction(
  _previous: TaxonomyState,
  formData: FormData,
): Promise<TaxonomyState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = shipmentInput.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path?.[0] ?? "");
    return { status: "error", message: `Champ incomplet ou invalide : ${field}.` };
  }
  const input = parsed.data;

  const eta = toDateOrNull(input.etaDate);
  const deadline = toDateOrNull(input.reservationDeadline);

  // Réserver après l'arrivée de la marchandise n'a pas de sens : le client
  // réserve ce qui n'est pas encore là.
  if (eta && deadline && deadline > eta) {
    return {
      status: "error",
      message: "La fin des réservations doit précéder la date d'arrivée.",
    };
  }

  const supabase = createAdminClient();
  const { error } = await supabase
    .from("shipments")
    .update({
      title_fr: input.titleFr,
      title_en: input.titleEn,
      notes_fr: input.notesFr || null,
      notes_en: input.notesEn || null,
      origin_country: input.originCountry || null,
      status: input.status,
      eta_date: eta,
      reservation_deadline: deadline,
      updated_at: new Date().toISOString(),
    })
    .eq("id", input.id);

  if (error) {
    console.error("Modification de l'arrivage refusée :", error);
    return { status: "error", message: "L'enregistrement a échoué." };
  }

  await logAdminAction(member.userId, "shipment.update", "shipments", input.id);

  revalidatePath("/admin/arrivages");
  revalidatePath("/", "layout");
  return { status: "saved" };
}

/**
 * Met l'arrivage en ligne, ou le retire.
 *
 * Publier sans date est refusé : la page d'accueil annonce une date d'arrivée
 * et une fin de réservation, et n'a rien à afficher sans elles.
 */
export async function toggleShipmentPublishAction(formData: FormData): Promise<void> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) return;

  const shipmentId = formData.get("shipmentId");
  const publish = formData.get("publish") === "1";
  if (typeof shipmentId !== "string") return;

  const supabase = createAdminClient();

  if (publish) {
    const { data } = await supabase
      .from("shipments")
      .select("eta_date, reservation_deadline")
      .eq("id", shipmentId)
      .limit(1);

    const row = data?.[0];
    if (!row?.eta_date || !row?.reservation_deadline) return;
  }

  const { error } = await supabase
    .from("shipments")
    .update({ is_published: publish, updated_at: new Date().toISOString() })
    .eq("id", shipmentId);

  if (error) {
    console.error("Publication de l'arrivage refusée :", error);
    return;
  }

  await logAdminAction(
    member.userId,
    publish ? "shipment.publish" : "shipment.unpublish",
    "shipments",
    shipmentId,
  );

  revalidatePath("/admin/arrivages");
  revalidatePath("/", "layout");
}

export async function addShipmentItemAction(
  _previous: TaxonomyState,
  formData: FormData,
): Promise<TaxonomyState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = z
    .object({
      shipmentId: z.uuid(),
      variantId: z.uuid(),
      plannedQuantity: z.string().trim(),
      deposit: z.string().trim().optional(),
    })
    .safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    return { status: "error", message: "Choisissez un format et une quantité." };
  }

  const planned = Number(parsed.data.plannedQuantity);
  if (!Number.isInteger(planned) || planned <= 0) {
    return { status: "error", message: "La quantité annoncée doit être un entier positif." };
  }

  const depositCents = parsed.data.deposit
    ? Math.round(Number(parsed.data.deposit.replace(",", ".")) * 100)
    : 0;

  if (!Number.isInteger(depositCents) || depositCents < 0) {
    return { status: "error", message: "L'acompte est invalide." };
  }

  const supabase = createAdminClient();
  const { error } = await supabase.from("shipment_items").insert({
    shipment_id: parsed.data.shipmentId,
    variant_id: parsed.data.variantId,
    planned_quantity: planned,
    deposit_cents: depositCents,
  });

  if (error) {
    console.error("Ajout au manifeste refusé :", error);
    return {
      status: "error",
      // La contrainte d'unicité est le refus le plus probable, et le seul que
      // l'utilisateur peut corriger lui-même.
      message:
        error.code === "23505"
          ? "Ce format figure déjà dans cet arrivage."
          : "L'ajout a échoué.",
    };
  }

  await logAdminAction(
    member.userId,
    "shipment.item_add",
    "shipment_items",
    parsed.data.shipmentId,
    { variantId: parsed.data.variantId, planned },
  );

  revalidatePath("/admin/arrivages");
  revalidatePath("/", "layout");
  return { status: "saved" };
}

/**
 * Retire un format du manifeste.
 *
 * Refusé dès qu'une réservation existe : la suppression en cascade effacerait
 * les réservations des clients, et donc leur acompte, sans laisser de trace.
 */
export async function removeShipmentItemAction(formData: FormData): Promise<void> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) return;

  const itemId = formData.get("itemId");
  if (typeof itemId !== "string") return;

  const supabase = createAdminClient();
  const { data } = await supabase
    .from("shipment_items")
    .select("reserved_quantity, shipment_id")
    .eq("id", itemId)
    .limit(1);

  const row = data?.[0];
  if (!row || (row.reserved_quantity as number) > 0) return;

  const { error } = await supabase.from("shipment_items").delete().eq("id", itemId);
  if (error) {
    console.error("Retrait du manifeste refusé :", error);
    return;
  }

  await logAdminAction(
    member.userId,
    "shipment.item_remove",
    "shipment_items",
    row.shipment_id as string,
  );

  revalidatePath("/admin/arrivages");
  revalidatePath("/", "layout");
}

/* -------------------------------------------------------------------------- */
/* Demandes de compte professionnel                                            */
/* -------------------------------------------------------------------------- */

/**
 * Tranche une demande de compte professionnel.
 *
 * Approuver engage un prix : `place_order` lit ce statut pour choisir entre le
 * tarif de gros et le prix public, et le panier fait de même à l'affichage.
 * D'où la réserve aux rôles qui engagent les prix, et la journalisation —
 * savoir qui a accordé quel tarif, et quand, se révèle indispensable le jour
 * où on le conteste.
 *
 * `wholesale_price_cents` reste inaccessible aux rôles publics au niveau de
 * PostgreSQL : il n'est lu que par la clé de service, côté serveur.
 *
 * Aucun courriel n'est envoyé au client : la file d'attente ne connaît pas ce
 * type de message. C'est à vous de le contacter, comme le formulaire le
 * promet.
 */
export async function decideBusinessAccountAction(formData: FormData): Promise<void> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) return;

  const id = formData.get("id");
  const decision = formData.get("decision");
  if (typeof id !== "string") return;
  if (decision !== "approved" && decision !== "rejected" && decision !== "pending") return;

  const supabase = createAdminClient();
  const { error } = await supabase
    .from("business_accounts")
    .update({
      status: decision,
      approved_by: decision === "approved" ? member.userId : null,
      approved_at: decision === "approved" ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);

  if (error) {
    console.error("Décision sur la demande professionnelle refusée :", error);
    return;
  }

  await logAdminAction(member.userId, `business.${decision}`, "business_accounts", id);

  revalidatePath("/admin/demandes-pro");
  revalidatePath("/admin");
  revalidatePath("/", "layout");
}

/* -------------------------------------------------------------------------- */
/* Création d'un produit                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Réduit un nom en identifiant d'URL : « Pulpe de madd congelée » devient
 * « pulpe-de-madd-congelee ». Les accents sont décomposés puis retirés, pour
 * qu'une URL reste lisible et tapable.
 */
function slugify(value: string): string {
  return value
    .normalize("NFD")
    // Les accents deviennent des caractères combinants après NFD ; on les
    // retire par leur plage Unicode plutôt qu'en les collant dans le source,
    // où ils seraient invisibles à la relecture.
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

const newProduct = z.object({
  nameFr: z.string().trim().min(2).max(160),
  nameEn: z.string().trim().min(2).max(160),
  categoryId: z.uuid().optional().or(z.literal("")),
  brandId: z.uuid().optional().or(z.literal("")),
  originCountry: z.string().trim().max(80).optional(),
  temperatureClass: z.enum(["ambient", "fresh", "refrigerated", "frozen"]),
  descriptionFr: z.string().trim().max(4000).optional(),
  descriptionEn: z.string().trim().max(4000).optional(),
  // Le premier format est obligatoire : un produit sans variante n'a ni prix
  // ni stock, donc rien à vendre. Mieux vaut le refuser que créer une coquille.
  variantLabelFr: z.string().trim().min(1).max(120),
  variantLabelEn: z.string().trim().min(1).max(120),
  sku: z.string().trim().min(2).max(60),
  netWeightG: z.string().trim().optional(),
});

export type NewProductState = { status: "idle" | "error"; message?: string };

export async function createProductAction(
  _previous: NewProductState,
  formData: FormData,
): Promise<NewProductState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = newProduct.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path?.[0] ?? "");
    return { status: "error", message: `Champ incomplet ou invalide : ${field}.` };
  }
  const input = parsed.data;

  const price = parseAmount(formData.get("retailPrice"));
  if (price === undefined || price === null) {
    return { status: "error", message: "Indiquez un prix de vente pour le format." };
  }

  const weight = input.netWeightG ? Number.parseInt(input.netWeightG, 10) : null;
  if (weight !== null && (!Number.isFinite(weight) || weight <= 0)) {
    return { status: "error", message: "Le poids net doit être un nombre de grammes." };
  }

  const supabase = createAdminClient();

  // Le slug doit être unique. Plutôt que d'échouer sur la contrainte, on
  // suffixe : « fonio », puis « fonio-2 », « fonio-3 ».
  const base = slugify(input.nameFr);
  if (!base) return { status: "error", message: "Le nom ne donne aucune adresse valide." };

  let slug = base;
  for (let attempt = 2; attempt <= 50; attempt += 1) {
    const { data } = await supabase
      .from("products")
      .select("id")
      .eq("slug", slug)
      .limit(1);
    if (!data?.length) break;
    slug = `${base}-${attempt}`;
  }

  const { data: created, error: productError } = await supabase
    .from("products")
    .insert({
      slug,
      name_fr: input.nameFr,
      name_en: input.nameEn,
      description_fr: input.descriptionFr || null,
      description_en: input.descriptionEn || null,
      category_id: input.categoryId || null,
      brand_id: input.brandId || null,
      origin_country: input.originCountry || null,
      temperature_class: input.temperatureClass,
      // Jamais publié à la création : le produit n'a ni photo ni description
      // relue. C'est à vous de décider quand il paraît.
      published_at: null,
    })
    .select("id")
    .single();

  if (productError || !created) {
    console.error("Création du produit refusée :", productError);
    const duplicate = productError?.code === "23505";
    return {
      status: "error",
      message: duplicate
        ? "Un produit porte déjà cette adresse. Changez légèrement le nom."
        : "La création a échoué.",
    };
  }

  const { error: variantError } = await supabase.from("product_variants").insert({
    product_id: created.id,
    sku: input.sku,
    label_fr: input.variantLabelFr,
    label_en: input.variantLabelEn,
    net_weight_g: weight,
    retail_price_cents: price,
    // Le prix vient d'être saisi à la main : ce n'est pas une valeur de
    // démonstration, contrairement à celles importées du catalogue Sonagoo.
    price_is_provisional: false,
    position: 0,
  });

  if (variantError) {
    // Sans format, le produit est invendable. On défait plutôt que de laisser
    // une fiche à moitié créée dans le catalogue.
    await supabase.from("products").delete().eq("id", created.id);
    console.error("Création du format refusée :", variantError);
    return {
      status: "error",
      message:
        variantError.code === "23505"
          ? "Ce code SKU est déjà utilisé par un autre format."
          : "Le format n'a pas pu être créé, le produit a donc été annulé.",
    };
  }

  await logAdminAction(member.userId, "product.create", "products", created.id, {
    slug,
    sku: input.sku,
  });

  revalidatePath("/admin/produits");
  redirect(`/admin/produits/${slug}`);
}

/* -------------------------------------------------------------------------- */
/* Modification d'un produit                                                   */
/* -------------------------------------------------------------------------- */

const editProduct = z.object({
  productId: z.uuid(),
  slug: z.string().trim().min(1),
  nameFr: z.string().trim().min(2).max(160),
  nameEn: z.string().trim().min(2).max(160),
  shortDescriptionFr: z.string().trim().max(400).optional(),
  shortDescriptionEn: z.string().trim().max(400).optional(),
  descriptionFr: z.string().trim().max(4000).optional(),
  descriptionEn: z.string().trim().max(4000).optional(),
  storageFr: z.string().trim().max(400).optional(),
  storageEn: z.string().trim().max(400).optional(),
  categoryId: z.uuid().optional().or(z.literal("")),
  brandId: z.uuid().optional().or(z.literal("")),
  originCountry: z.string().trim().max(80).optional(),
  temperatureClass: z.enum(["ambient", "fresh", "refrigerated", "frozen"]),
  // Libellé affiché sur le site (« En arrivage », « Épuisé »…). Il ne change
  // pas le stock : la vente au panier dépend toujours des quantités réelles.
  availabilityStatus: z
    .enum(["in_stock", "low_stock", "out_of_stock", "coming_soon", "preorder", "incoming"])
    .optional(),
  allergens: z.string().trim().max(400).optional(),
});

/**
 * Enregistre les informations d'un produit existant.
 *
 * **L'adresse (`slug`) n'est pas modifiable.** Elle est déjà indexée par les
 * moteurs de recherche, partagée dans des liens et peut-être imprimée quelque
 * part ; la changer transformerait chacun de ces liens en page introuvable.
 * Renommer un produit ne touche donc que ce qui s'affiche.
 */
export async function updateProductAction(
  _previous: PricingState,
  formData: FormData,
): Promise<PricingState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = editProduct.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path?.[0] ?? "");
    return { status: "error", message: `Champ incomplet ou invalide : ${field}.` };
  }
  const input = parsed.data;

  // Saisis séparés par des virgules, rangés en tableau. Les doublons et les
  // entrées vides disparaissent : « gluten, , Gluten » donne un seul allergène.
  const allergens = Array.from(
    new Set(
      (input.allergens ?? "")
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  );

  const supabase = createAdminClient();
  const { error } = await supabase
    .from("products")
    .update({
      name_fr: input.nameFr,
      name_en: input.nameEn,
      short_description_fr: input.shortDescriptionFr || null,
      short_description_en: input.shortDescriptionEn || null,
      description_fr: input.descriptionFr || null,
      description_en: input.descriptionEn || null,
      storage_fr: input.storageFr || null,
      storage_en: input.storageEn || null,
      category_id: input.categoryId || null,
      brand_id: input.brandId || null,
      origin_country: input.originCountry || null,
      temperature_class: input.temperatureClass,
      ...(input.availabilityStatus ? { availability_status: input.availabilityStatus } : {}),
      allergens,
      is_featured: formData.get("isFeatured") === "on",
      is_new: formData.get("isNew") === "on",
    })
    .eq("id", input.productId);

  if (error) {
    console.error("Modification du produit refusée :", error);
    return { status: "error", message: "L'enregistrement a échoué." };
  }

  await logAdminAction(member.userId, "product.update", "products", input.productId, {
    slug: input.slug,
  });

  revalidatePath(`/admin/produits/${input.slug}`);
  revalidatePath("/admin/produits");
  // La fiche publique et la boutique sont prégénérées : sans cela, le nouveau
  // nom n'apparaîtrait qu'à la prochaine revalidation, dans cinq minutes.
  revalidatePath("/", "layout");
  return { status: "saved" };
}

/* -------------------------------------------------------------------------- */
/* Formats d'un produit                                                        */
/* -------------------------------------------------------------------------- */

const newVariant = z.object({
  productId: z.uuid(),
  slug: z.string().trim().min(1),
  labelFr: z.string().trim().min(1).max(120),
  labelEn: z.string().trim().min(1).max(120),
  sku: z.string().trim().min(2).max(60),
  netWeightG: z.string().trim().optional(),
});

/** Ajoute un format à un produit existant. */
export async function addVariantAction(
  _previous: PricingState,
  formData: FormData,
): Promise<PricingState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = newVariant.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path?.[0] ?? "");
    return { status: "error", message: `Champ incomplet ou invalide : ${field}.` };
  }
  const input = parsed.data;

  const price = parseAmount(formData.get("retailPrice"));
  if (price === undefined || price === null) {
    return { status: "error", message: "Indiquez un prix de vente." };
  }

  const weight = input.netWeightG ? Number.parseInt(input.netWeightG, 10) : null;
  if (weight !== null && (!Number.isFinite(weight) || weight <= 0)) {
    return { status: "error", message: "Le poids net doit être un nombre de grammes." };
  }

  const supabase = createAdminClient();

  // Le nouveau format se range après les autres.
  const { data: existing } = await supabase
    .from("product_variants")
    .select("position")
    .eq("product_id", input.productId);

  const position = (existing ?? []).reduce(
    (max, row) => Math.max(max, ((row.position as number) ?? 0) + 1),
    0,
  );

  const { error } = await supabase.from("product_variants").insert({
    product_id: input.productId,
    sku: input.sku,
    label_fr: input.labelFr,
    label_en: input.labelEn,
    net_weight_g: weight,
    retail_price_cents: price,
    price_is_provisional: false,
    position,
  });

  if (error) {
    console.error("Ajout du format refusé :", error);
    return {
      status: "error",
      message:
        error.code === "23505"
          ? "Ce code SKU est déjà utilisé par un autre format."
          : "Le format n'a pas pu être ajouté.",
    };
  }

  await logAdminAction(member.userId, "variant.create", "products", input.productId, {
    sku: input.sku,
  });

  revalidatePath(`/admin/produits/${input.slug}`);
  revalidatePath("/", "layout");
  return { status: "saved" };
}

/**
 * Active ou retire un format de la vente.
 *
 * Désactiver plutôt que supprimer, par défaut : un format retiré disparaît du
 * site et des paniers, mais son historique de stock et ses lignes de commande
 * restent lisibles. Supprimer effacerait le registre des mouvements.
 */
export async function toggleVariantActiveAction(formData: FormData): Promise<void> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) return;

  const variantId = formData.get("variantId");
  const slug = String(formData.get("slug") ?? "");
  const active = formData.get("active") === "1";
  if (typeof variantId !== "string" || !z.uuid().safeParse(variantId).success) return;

  const supabase = createAdminClient();
  const { data } = await supabase
    .from("product_variants")
    .update({ is_active: active })
    .eq("id", variantId)
    .select("product_id, sku");

  if (data?.[0]) {
    await logAdminAction(
      member.userId,
      active ? "variant.activate" : "variant.deactivate",
      "products",
      data[0].product_id as string,
      { sku: data[0].sku },
    );
  }

  revalidatePath(`/admin/produits/${slug}`);
  revalidatePath("/", "layout");
}

/**
 * Supprime un format — réservé à ceux qui n'ont jamais été commandés.
 *
 * `order_items` conserve un instantané du nom et du prix, donc l'historique
 * survivrait à la suppression ; mais le registre des mouvements de stock, lui,
 * disparaîtrait en cascade. Un format qui a servi se désactive, il ne
 * s'efface pas.
 */
export async function deleteVariantAction(formData: FormData): Promise<void> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) return;

  const variantId = formData.get("variantId");
  const slug = String(formData.get("slug") ?? "");
  if (typeof variantId !== "string" || !z.uuid().safeParse(variantId).success) return;

  const supabase = createAdminClient();

  const { data: ordered } = await supabase
    .from("order_items")
    .select("id")
    .eq("variant_id", variantId)
    .limit(1);

  if (ordered && ordered.length > 0) return;

  const { data: moved } = await supabase
    .from("stock_movements")
    .select("id")
    .eq("variant_id", variantId)
    .limit(1);

  if (moved && moved.length > 0) return;

  const { data } = await supabase
    .from("product_variants")
    .delete()
    .eq("id", variantId)
    .select("product_id, sku");

  if (data?.[0]) {
    await logAdminAction(
      member.userId,
      "variant.delete",
      "products",
      data[0].product_id as string,
      { sku: data[0].sku },
    );
  }

  revalidatePath(`/admin/produits/${slug}`);
  revalidatePath("/", "layout");
}

/* -------------------------------------------------------------------------- */
/* Catégories et marques                                                       */
/* -------------------------------------------------------------------------- */

export type TaxonomyState = { status: "idle" | "saved" | "error"; message?: string };

const categoryInput = z.object({
  id: z.uuid().optional().or(z.literal("")),
  nameFr: z.string().trim().min(2).max(120),
  nameEn: z.string().trim().min(2).max(120),
  descriptionFr: z.string().trim().max(1000).optional(),
  descriptionEn: z.string().trim().max(1000).optional(),
  position: z.string().trim().optional(),
});

export async function saveCategoryAction(
  _previous: TaxonomyState,
  formData: FormData,
): Promise<TaxonomyState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = categoryInput.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { status: "error", message: "Nom manquant ou trop court." };
  }
  const input = parsed.data;

  const position = Number.parseInt(input.position || "0", 10);
  const supabase = createAdminClient();

  const values = {
    name_fr: input.nameFr,
    name_en: input.nameEn,
    description_fr: input.descriptionFr || null,
    description_en: input.descriptionEn || null,
    position: Number.isFinite(position) ? position : 0,
    is_active: formData.get("isActive") === "on",
    show_in_mega_menu: formData.get("showInMegaMenu") === "on",
  };

  if (input.id) {
    // L'adresse d'une catégorie n'est pas modifiable, pour la même raison que
    // celle d'un produit : elle vit dans des liens déjà partagés.
    const { error } = await supabase
      .from("categories")
      .update(values)
      .eq("id", input.id);
    if (error) {
      console.error("Modification de la catégorie refusée :", error);
      return { status: "error", message: "L'enregistrement a échoué." };
    }
    await logAdminAction(member.userId, "category.update", "categories", input.id);
  } else {
    const slug = slugify(input.nameFr);
    if (!slug) return { status: "error", message: "Le nom ne donne aucune adresse valide." };

    const { error } = await supabase.from("categories").insert({ ...values, slug });
    if (error) {
      console.error("Création de la catégorie refusée :", error);
      return {
        status: "error",
        message:
          error.code === "23505"
            ? "Une catégorie porte déjà cette adresse."
            : "La création a échoué.",
      };
    }
    await logAdminAction(member.userId, "category.create", "categories", null, { slug });
  }

  revalidatePath("/admin/categories");
  revalidatePath("/", "layout");
  return { status: "saved" };
}

const brandInput = z.object({
  id: z.uuid().optional().or(z.literal("")),
  name: z.string().trim().min(2).max(120),
  descriptionFr: z.string().trim().max(1000).optional(),
  descriptionEn: z.string().trim().max(1000).optional(),
  originCountry: z.string().trim().max(80).optional(),
});

export async function saveBrandAction(
  _previous: TaxonomyState,
  formData: FormData,
): Promise<TaxonomyState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = brandInput.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { status: "error", message: "Nom manquant ou trop court." };
  }
  const input = parsed.data;

  const supabase = createAdminClient();
  const values = {
    name: input.name,
    description_fr: input.descriptionFr || null,
    description_en: input.descriptionEn || null,
    origin_country: input.originCountry || null,
    is_active: formData.get("isActive") === "on",
    is_partner: formData.get("isPartner") === "on",
  };

  if (input.id) {
    const { error } = await supabase.from("brands").update(values).eq("id", input.id);
    if (error) {
      console.error("Modification de la marque refusée :", error);
      return { status: "error", message: "L'enregistrement a échoué." };
    }
    await logAdminAction(member.userId, "brand.update", "brands", input.id);
  } else {
    const slug = slugify(input.name);
    if (!slug) return { status: "error", message: "Le nom ne donne aucune adresse valide." };

    const { error } = await supabase.from("brands").insert({ ...values, slug });
    if (error) {
      console.error("Création de la marque refusée :", error);
      return {
        status: "error",
        message:
          error.code === "23505"
            ? "Une marque porte déjà cette adresse."
            : "La création a échoué.",
      };
    }
    await logAdminAction(member.userId, "brand.create", "brands", null, { slug });
  }

  revalidatePath("/admin/marques");
  revalidatePath("/", "layout");
  return { status: "saved" };
}

/* -------------------------------------------------------------------------- */
/* Pages institutionnelles                                                     */
/* -------------------------------------------------------------------------- */

const pageInput = z.object({
  id: z.uuid().optional().or(z.literal("")),
  slug: z.string().trim().min(1).max(120),
  titleFr: z.string().trim().min(2).max(200),
  titleEn: z.string().trim().min(2).max(200),
  bodyFr: z.string().max(60000).optional(),
  bodyEn: z.string().max(60000).optional(),
});

/**
 * Enregistre une page institutionnelle.
 *
 * Deux cases décident de ce que le visiteur voit, et méritent d'être
 * comprises avant d'être cochées :
 *
 * - **Publiée** — la politique RLS ne montre au public que les pages
 *   publiées. Décocher retire la page du site sans la supprimer.
 * - **Brouillon juridique** — affiche l'encadré « à faire valider » et retire
 *   la page de l'indexation. La décocher revient à déclarer que le texte a
 *   été relu et engage l'entreprise ; c'est pour cela qu'elle est réservée au
 *   super administrateur.
 */
export async function savePageAction(
  _previous: TaxonomyState,
  formData: FormData,
): Promise<TaxonomyState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = pageInput.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path?.[0] ?? "");
    return { status: "error", message: `Champ incomplet ou invalide : ${field}.` };
  }
  const input = parsed.data;

  const supabase = createAdminClient();

  // Retirer la mention « brouillon » déclare qu'un professionnel a relu le
  // texte. Un gestionnaire peut corriger une faute ; seul le super
  // administrateur peut engager l'entreprise sur un contenu juridique.
  const wantsDraft = formData.get("isDraftLegal") === "on";
  const canChangeDraft = hasRole(member, "super_admin");

  const values: Record<string, unknown> = {
    slug: input.slug,
    title_fr: input.titleFr,
    title_en: input.titleEn,
    body_fr: input.bodyFr || null,
    body_en: input.bodyEn || null,
    is_published: formData.get("isPublished") === "on",
    updated_at: new Date().toISOString(),
  };

  if (input.id) {
    const { data: before } = await supabase
      .from("pages")
      .select("is_draft_legal")
      .eq("id", input.id)
      .limit(1);

    const previousDraft = Boolean(before?.[0]?.is_draft_legal);
    values.is_draft_legal = canChangeDraft ? wantsDraft : previousDraft;

    const { error } = await supabase.from("pages").update(values).eq("id", input.id);
    if (error) {
      console.error("Modification de la page refusée :", error);
      return { status: "error", message: "L'enregistrement a échoué." };
    }

    await logAdminAction(member.userId, "page.update", "pages", input.id, {
      slug: input.slug,
      draft_legal: values.is_draft_legal,
    });

    if (!canChangeDraft && wantsDraft !== previousDraft) {
      return {
        status: "error",
        message:
          "Texte enregistré, mais seul un super administrateur peut retirer ou poser la mention « brouillon juridique ».",
      };
    }
  } else {
    // Une page créée ici part en brouillon juridique si la case est cochée,
    // et non publiée par défaut : on ne met pas un texte en ligne par accident.
    values.is_draft_legal = wantsDraft;

    const { error } = await supabase.from("pages").insert(values);
    if (error) {
      console.error("Création de la page refusée :", error);
      return {
        status: "error",
        message:
          error.code === "23505"
            ? "Une page occupe déjà cette adresse."
            : "La création a échoué.",
      };
    }
    await logAdminAction(member.userId, "page.create", "pages", null, { slug: input.slug });
  }

  revalidatePath("/admin/pages");
  revalidatePath(`/admin/pages/${input.slug}`);
  // La page publique est prégénérée : sans cela, la correction n'apparaîtrait
  // qu'à la revalidation suivante, cinq minutes plus tard.
  revalidatePath("/", "layout");
  return { status: "saved" };
}

/* -------------------------------------------------------------------------- */
/* Recettes                                                                    */
/* -------------------------------------------------------------------------- */

const recipeInput = z.object({
  id: z.uuid(),
  titleFr: z.string().trim().min(2).max(200),
  titleEn: z.string().trim().min(2).max(200),
  descriptionFr: z.string().trim().max(600).optional(),
  descriptionEn: z.string().trim().max(600).optional(),
  prepTime: z.string().trim().optional(),
  cookTime: z.string().trim().optional(),
  servings: z.string().trim().optional(),
  ingredients: z.string().max(8000).optional(),
  steps: z.string().max(20000).optional(),
});

/**
 * Une ligne par entrée, les deux langues séparées par une barre verticale :
 *
 *   2 c. à soupe de poudre de baobab | 2 tbsp baobab powder
 *
 * Sans barre, le même texte sert dans les deux langues — pratique pour
 * « 1 litre d'eau », qui n'a pas besoin d'être traduit.
 */
function parseRecipeLines(raw: string | undefined) {
  return (raw ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [fr, en] = line.split("|").map((part) => part.trim());
      return { fr, en: en || fr };
    })
    .filter((line) => line.fr.length > 0);
}

function parseCount(raw: string | undefined): number {
  const value = Number.parseInt((raw ?? "").trim() || "0", 10);
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

/**
 * Crée une recette, vide, puis ouvre son éditeur.
 *
 * Seuls les deux titres sont demandés : le reste s'écrit dans la foulée, sur
 * un écran fait pour ça. Réclamer ingrédients et étapes dans un formulaire de
 * création obligerait à tout rédiger d'un trait, sans pouvoir enregistrer en
 * chemin.
 *
 * La recette naît **non publiée**, et l'action d'enregistrement refuse de
 * publier une recette sans étape : elle ne peut donc pas paraître vide.
 */
export async function createRecipeAction(
  _previous: TaxonomyState,
  formData: FormData,
): Promise<TaxonomyState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = z
    .object({
      titleFr: z.string().trim().min(2).max(200),
      titleEn: z.string().trim().min(2).max(200),
    })
    .safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    return { status: "error", message: "Les deux titres sont requis." };
  }

  const base = slugify(parsed.data.titleFr);
  if (!base) return { status: "error", message: "Le titre ne donne aucune adresse valide." };

  const supabase = createAdminClient();

  // Même suffixage que pour les produits : « thiakry », puis « thiakry-2 ».
  let slug = base;
  for (let attempt = 2; attempt <= 50; attempt += 1) {
    const { data } = await supabase.from("recipes").select("id").eq("slug", slug).limit(1);
    if (!data?.length) break;
    slug = `${base}-${attempt}`;
  }

  const { error } = await supabase.from("recipes").insert({
    slug,
    title_fr: parsed.data.titleFr,
    title_en: parsed.data.titleEn,
    ingredients: [],
    steps: [],
    is_published: false,
  });

  if (error) {
    console.error("Création de la recette refusée :", error);
    return { status: "error", message: "La création a échoué." };
  }

  await logAdminAction(member.userId, "recipe.create", "recipes", null, { slug });

  revalidatePath("/admin/recettes");
  redirect(`/admin/recettes/${slug}`);
}

/**
 * Met une recette en ligne ou la retire, depuis la liste.
 *
 * Même garde-fou qu'à l'enregistrement : une recette sans étape publierait une
 * page qui n'apprend rien. Le refus est silencieux ici — la liste ne porte pas
 * de zone de message — mais l'état affiché ne bouge pas, ce qui se voit.
 */
export async function toggleRecipePublishAction(formData: FormData): Promise<void> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) return;

  const recipeId = formData.get("recipeId");
  const publish = formData.get("publish") === "1";
  if (typeof recipeId !== "string") return;

  const supabase = createAdminClient();

  if (publish) {
    const { data } = await supabase
      .from("recipes")
      .select("steps")
      .eq("id", recipeId)
      .limit(1);

    const steps = (data?.[0]?.steps as unknown[] | null) ?? [];
    if (steps.length === 0) return;
  }

  const { error } = await supabase
    .from("recipes")
    .update({ is_published: publish, updated_at: new Date().toISOString() })
    .eq("id", recipeId);

  if (error) {
    console.error("Bascule de publication refusée :", error);
    return;
  }

  await logAdminAction(
    member.userId,
    publish ? "recipe.publish" : "recipe.unpublish",
    "recipes",
    recipeId,
  );

  revalidatePath("/admin/recettes");
  revalidatePath("/", "layout");
}

export async function saveRecipeAction(
  _previous: TaxonomyState,
  formData: FormData,
): Promise<TaxonomyState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = recipeInput.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path?.[0] ?? "");
    return { status: "error", message: `Champ incomplet ou invalide : ${field}.` };
  }
  const input = parsed.data;

  const ingredients = parseRecipeLines(input.ingredients);
  const steps = parseRecipeLines(input.steps);
  const wantsPublished = formData.get("isPublished") === "on";

  // Publier une recette sans étapes met en ligne une page qui n'apprend rien,
  // et ferait remonter une fiche vide dans les moteurs de recherche.
  if (wantsPublished && steps.length === 0) {
    return {
      status: "error",
      message:
        "Une recette sans étape ne peut pas être publiée. Écrivez la préparation, ou décochez « visible sur le site ».",
    };
  }

  const supabase = createAdminClient();
  const { error } = await supabase
    .from("recipes")
    .update({
      title_fr: input.titleFr,
      title_en: input.titleEn,
      description_fr: input.descriptionFr || null,
      description_en: input.descriptionEn || null,
      prep_time_minutes: parseCount(input.prepTime),
      cook_time_minutes: parseCount(input.cookTime),
      // La base n'accepte que NULL ou un nombre strictement positif : « 0 »,
      // c'est « pas de portions indiquées ».
      servings: parseCount(input.servings) > 0 ? parseCount(input.servings) : null,
      ingredients,
      steps,
      is_published: wantsPublished,
      updated_at: new Date().toISOString(),
    })
    .eq("id", input.id);

  if (error) {
    console.error("Modification de la recette refusée :", error);
    return { status: "error", message: "L'enregistrement a échoué." };
  }

  await logAdminAction(member.userId, "recipe.update", "recipes", input.id, {
    ingredients: ingredients.length,
    steps: steps.length,
  });

  revalidatePath("/admin/recettes");
  revalidatePath("/", "layout");
  return { status: "saved" };
}

/* -------------------------------------------------------------------------- */
/* Mouvements de stock                                                         */
/* -------------------------------------------------------------------------- */

export type StockState = { status: "idle" | "saved" | "error"; message?: string };

/** Identifiant d'un emplacement (MTL ou QC) ; null s'il n'existe pas. */
async function locationIdByCode(
  supabase: ReturnType<typeof createAdminClient>,
  code: string,
): Promise<string | null> {
  const { data } = await supabase.from("stock_locations").select("id").eq("code", code).limit(1);
  return (data?.[0]?.id as string | undefined) ?? null;
}

const stockTransfer = z.object({
  variantId: z.uuid(),
  from: z.enum(["MTL", "QC"]),
  to: z.enum(["MTL", "QC"]),
  quantity: z.string().trim().min(1),
  reason: z.string().trim().max(200).optional(),
});

/** Déplace du stock d'un emplacement à l'autre. Le total ne change pas. */
export async function transferStockAction(
  _previous: StockState,
  formData: FormData,
): Promise<StockState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = stockTransfer.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", message: "Formulaire incomplet." };
  const input = parsed.data;
  if (input.from === input.to) {
    return { status: "error", message: "Choisissez deux emplacements différents." };
  }
  const quantity = Number.parseInt(input.quantity, 10);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return { status: "error", message: "Indiquez un nombre d'unités supérieur à zéro." };
  }

  const supabase = createAdminClient();
  const [fromId, toId] = await Promise.all([
    locationIdByCode(supabase, input.from),
    locationIdByCode(supabase, input.to),
  ]);
  if (!fromId || !toId) return { status: "error", message: "Emplacement inconnu." };

  const { error } = await supabase.rpc("transfer_stock", {
    p_variant_id: input.variantId,
    p_quantity: quantity,
    p_from: fromId,
    p_to: toId,
    p_actor_id: member.userId,
    p_reason: input.reason || null,
  });
  if (error) {
    console.error("Transfert de stock refusé :", error);
    return { status: "error", message: error.message };
  }

  await logAdminAction(member.userId, "stock.transfer", "product_variants", input.variantId, {
    from: input.from,
    to: input.to,
    quantity,
  });
  revalidatePath("/admin/stocks");
  return { status: "saved" };
}

const stockMovement = z.object({
  variantId: z.uuid(),
  // `reception` et `return` font entrer de la marchandise, `loss` en fait
  // sortir, `adjustment` corrige dans les deux sens.
  movementType: z.enum(["reception", "adjustment", "loss", "return"]),
  quantity: z.string().trim().min(1),
  direction: z.enum(["in", "out"]).optional(),
  reason: z.string().trim().max(300).optional(),
  lotCode: z.string().trim().max(80).optional(),
  expiresAt: z.string().trim().max(10).optional(),
  location: z.enum(["MTL", "QC"]).default("MTL"),
});

/**
 * Enregistre une réception, un ajustement ou une perte.
 *
 * Rien n'écrit `stock_levels` directement : tout passe par la fonction SQL,
 * qui verrouille la ligne, refuse de descendre sous les quantités déjà
 * réservées et écrit le registre dans la même transaction. Une quantité
 * corrigée sans trace est un écart d'inventaire que plus personne ne saura
 * expliquer trois mois plus tard.
 */
export async function recordStockMovementAction(
  _previous: StockState,
  formData: FormData,
): Promise<StockState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = stockMovement.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { status: "error", message: "Formulaire incomplet." };
  }
  const input = parsed.data;

  const quantity = Number.parseInt(input.quantity, 10);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return { status: "error", message: "Indiquez un nombre d'unités supérieur à zéro." };
  }

  // La quantité est toujours saisie en positif ; c'est le type de mouvement,
  // ou le sens choisi pour un ajustement, qui décide du signe. Demander un
  // nombre négatif à quelqu'un qui déclare une casse serait une invitation à
  // se tromper.
  const negative =
    input.movementType === "loss" ||
    (input.movementType === "adjustment" && input.direction === "out");

  const supabase = createAdminClient();
  const locationId = await locationIdByCode(supabase, input.location);
  if (!locationId) return { status: "error", message: "Emplacement inconnu." };

  const { error } = await supabase.rpc("record_stock_movement", {
    p_variant_id: input.variantId,
    p_quantity_delta: negative ? -quantity : quantity,
    p_movement_type: input.movementType,
    p_actor_id: member.userId,
    p_reason: input.reason || null,
    p_lot_code: input.movementType === "reception" ? input.lotCode || null : null,
    p_expires_at:
      input.movementType === "reception" && input.expiresAt ? input.expiresAt : null,
    p_location_id: locationId,
  });

  if (error) {
    // Les messages de la fonction sont écrits pour être lus tels quels par la
    // personne qui saisit : « il n'y a que 12 en stock » vaut mieux que
    // « violation de contrainte ».
    console.error("Mouvement de stock refusé :", error);
    return { status: "error", message: error.message };
  }

  await logAdminAction(member.userId, "stock.movement", "product_variants", input.variantId, {
    type: input.movementType,
    delta: negative ? -quantity : quantity,
  });

  revalidatePath("/admin/stocks");
  revalidatePath("/admin");
  revalidatePath("/", "layout");
  return { status: "saved" };
}

/* -------------------------------------------------------------------------- */
/* Photographies                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Formats acceptés, vérifiés ici en plus du bucket.
 *
 * Le bucket refuse déjà tout le reste, mais un refus côté base remonte comme
 * une erreur opaque ; ce contrôle-ci permet d'expliquer le problème à la
 * personne qui téléverse.
 */
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/avif"];
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export type PhotoState = { status: "idle" | "saved" | "error"; message?: string };

/**
 * Téléverse une photo et l'attache au produit.
 *
 * Le fichier part sous un nom tiré au sort, jamais sous celui d'origine :
 * « IMG_4821 (copie).JPG » ferait une URL fragile, et un nom fourni par
 * l'utilisateur permettrait d'écraser un fichier existant en le devinant.
 */
export async function uploadProductPhotosAction(
  _previous: PhotoState,
  formData: FormData,
): Promise<PhotoState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const productId = formData.get("productId");
  const slug = String(formData.get("slug") ?? "");

  if (typeof productId !== "string" || !z.uuid().safeParse(productId).success) {
    return { status: "error", message: "Produit inconnu." };
  }

  const files = formData
    .getAll("photo")
    .filter((entry): entry is File => entry instanceof File && entry.size > 0);

  if (files.length === 0) {
    return { status: "error", message: "Choisissez au moins une image." };
  }

  const supabase = createAdminClient();

  // La position de départ est lue une seule fois : les photos envoyées
  // ensemble se rangent dans l'ordre où elles ont été choisies.
  const { data: existing } = await supabase
    .from("product_images")
    .select("id")
    .eq("product_id", productId);

  let position = (existing ?? []).length;
  const alts = {
    fr: String(formData.get("altFr") ?? "").trim() || null,
    en: String(formData.get("altEn") ?? "").trim() || null,
  };

  let added = 0;
  const refusees: string[] = [];

  for (const file of files) {
    if (!IMAGE_TYPES.includes(file.type)) {
      refusees.push(`${file.name} : format refusé`);
      continue;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      refusees.push(`${file.name} : ${(file.size / 1024 / 1024).toFixed(1)} Mo`);
      continue;
    }

    const extension = file.type.split("/")[1].replace("jpeg", "jpg");
    const storagePath = `${productId}/${randomUUID()}.${extension}`;

    const { error: uploadError } = await supabase.storage
      .from("produits")
      .upload(storagePath, file, { contentType: file.type, upsert: false });

    if (uploadError) {
      console.error("Téléversement refusé :", uploadError);
      refusees.push(`${file.name} : téléversement échoué`);
      continue;
    }

    const { error: insertError } = await supabase.from("product_images").insert({
      product_id: productId,
      storage_path: storagePath,
      // Les descriptions ne valent que pour un envoi unique : la même phrase
      // répétée sur cinq photos renseignerait moins qu'elle n'embrouillerait.
      alt_fr: files.length === 1 ? alts.fr : null,
      alt_en: files.length === 1 ? alts.en : null,
      position,
      // La première photo du produit devient la principale d'office : sans
      // cela, un produit avec une seule photo n'en afficherait aucune.
      is_primary: position === 0,
    });

    if (insertError) {
      // Le fichier est déjà en ligne : le retirer évite de laisser un orphelin
      // que plus rien ne référence et que personne ne saura retrouver.
      await supabase.storage.from("produits").remove([storagePath]);
      console.error("Enregistrement de la photo refusé :", insertError);
      refusees.push(`${file.name} : enregistrement échoué`);
      continue;
    }

    position += 1;
    added += 1;
  }

  if (added > 0) {
    await logAdminAction(member.userId, "product.photo.add", "products", productId, {
      added,
      refusees: refusees.length,
    });
    revalidatePath(`/admin/produits/${slug}`);
    revalidatePath("/", "layout");
  }

  if (added === 0) {
    return {
      status: "error",
      message: `Aucune photo ajoutée — ${refusees.join(", ")}. Formats acceptés : JPEG, PNG, WebP, AVIF, 5 Mo au maximum.`,
    };
  }

  return {
    status: "saved",
    message:
      refusees.length === 0
        ? `${added} photo${added > 1 ? "s" : ""} ajoutée${added > 1 ? "s" : ""}.`
        : `${added} ajoutée${added > 1 ? "s" : ""}, ${refusees.length} refusée${refusees.length > 1 ? "s" : ""} — ${refusees.join(", ")}.`,
  };
}


/** Chemin d'un objet dans le bucket `recettes`, déduit de son URL publique. */
function recipeImagePath(url: string | null): string | null {
  if (!url) return null;
  const marker = "/storage/v1/object/public/recettes/";
  const index = url.indexOf(marker);
  return index === -1 ? null : decodeURIComponent(url.slice(index + marker.length));
}

/**
 * Remplace la photo d'une recette. Une seule photo par recette : la nouvelle
 * remplace l'ancienne, qui est retirée du stockage pour ne pas laisser de
 * fichier orphelin.
 */
export async function uploadRecipeImageAction(
  _previous: PhotoState,
  formData: FormData,
): Promise<PhotoState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const recipeId = formData.get("recipeId");
  const slug = String(formData.get("slug") ?? "");
  if (typeof recipeId !== "string" || !z.uuid().safeParse(recipeId).success) {
    return { status: "error", message: "Recette inconnue." };
  }

  const file = formData.get("photo");
  if (!(file instanceof File) || file.size === 0) {
    return { status: "error", message: "Choisissez une image." };
  }
  if (!IMAGE_TYPES.includes(file.type)) {
    return { status: "error", message: "Format refusé. Utilisez JPEG, PNG, WebP ou AVIF." };
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return { status: "error", message: `Image trop lourde (${(file.size / 1024 / 1024).toFixed(1)} Mo, 5 Mo au maximum).` };
  }

  const supabase = createAdminClient();
  const { data: recipe } = await supabase
    .from("recipes")
    .select("image_url")
    .eq("id", recipeId)
    .limit(1)
    .maybeSingle();
  if (!recipe) return { status: "error", message: "Recette introuvable." };

  const extension = file.type.split("/")[1].replace("jpeg", "jpg");
  const storagePath = `${recipeId}/${randomUUID()}.${extension}`;

  const { error: uploadError } = await supabase.storage
    .from("recettes")
    .upload(storagePath, file, { contentType: file.type, upsert: false });
  if (uploadError) {
    console.error("Téléversement de photo de recette refusé :", uploadError);
    return { status: "error", message: "Le téléversement a échoué. Réessayez." };
  }

  const publicUrl = supabase.storage.from("recettes").getPublicUrl(storagePath).data.publicUrl;
  const { error: updateError } = await supabase
    .from("recipes")
    .update({ image_url: publicUrl })
    .eq("id", recipeId);
  if (updateError) {
    await supabase.storage.from("recettes").remove([storagePath]);
    console.error("Enregistrement de la photo de recette refusé :", updateError);
    return { status: "error", message: "L'enregistrement a échoué. Réessayez." };
  }

  const previousPath = recipeImagePath(recipe.image_url as string | null);
  if (previousPath) await supabase.storage.from("recettes").remove([previousPath]);

  await logAdminAction(member.userId, "recipe.image.replace", "recipes", recipeId, {});
  revalidatePath(`/admin/recettes/${slug}`);
  revalidatePath("/recettes", "layout");
  revalidatePath("/", "layout");
  return { status: "saved", message: "Photo enregistrée." };
}

/** Retire la photo d'une recette. La recette reste, sans image. */
export async function removeRecipeImageAction(formData: FormData): Promise<void> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) return;

  const recipeId = formData.get("recipeId");
  const slug = String(formData.get("slug") ?? "");
  if (typeof recipeId !== "string" || !z.uuid().safeParse(recipeId).success) return;

  const supabase = createAdminClient();
  const { data: recipe } = await supabase
    .from("recipes")
    .select("image_url")
    .eq("id", recipeId)
    .limit(1)
    .maybeSingle();
  if (!recipe) return;

  const { error } = await supabase.from("recipes").update({ image_url: null }).eq("id", recipeId);
  if (error) {
    console.error("Retrait de la photo de recette refusé :", error);
    return;
  }

  const previousPath = recipeImagePath(recipe.image_url as string | null);
  if (previousPath) await supabase.storage.from("recettes").remove([previousPath]);

  await logAdminAction(member.userId, "recipe.image.remove", "recipes", recipeId, {});
  revalidatePath(`/admin/recettes/${slug}`);
  revalidatePath("/recettes", "layout");
  revalidatePath("/", "layout");
}

export async function deleteProductPhotoAction(formData: FormData): Promise<void> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) return;

  const photoId = formData.get("photoId");
  const slug = String(formData.get("slug") ?? "");
  if (typeof photoId !== "string" || !z.uuid().safeParse(photoId).success) return;

  const supabase = createAdminClient();
  const { data } = await supabase
    .from("product_images")
    .select("id, product_id, storage_path, is_primary")
    .eq("id", photoId)
    .limit(1);

  const photo = data?.[0];
  if (!photo) return;

  await supabase.from("product_images").delete().eq("id", photoId);
  await supabase.storage.from("produits").remove([photo.storage_path as string]);

  // Si la principale disparaît, la suivante prend le relais — sinon le produit
  // se retrouverait avec des photos mais plus aucune à afficher.
  if (photo.is_primary) {
    const { data: rest } = await supabase
      .from("product_images")
      .select("id")
      .eq("product_id", photo.product_id as string)
      .order("position")
      .limit(1);
    if (rest?.[0]) {
      await supabase
        .from("product_images")
        .update({ is_primary: true })
        .eq("id", rest[0].id as string);
    }
  }

  await logAdminAction(
    member.userId,
    "product.photo.remove",
    "products",
    photo.product_id as string,
    { storage_path: photo.storage_path },
  );

  revalidatePath(`/admin/produits/${slug}`);
  revalidatePath("/", "layout");
}

export async function setPrimaryPhotoAction(formData: FormData): Promise<void> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) return;

  const photoId = formData.get("photoId");
  const slug = String(formData.get("slug") ?? "");
  if (typeof photoId !== "string" || !z.uuid().safeParse(photoId).success) return;

  const supabase = createAdminClient();
  const { data } = await supabase
    .from("product_images")
    .select("product_id")
    .eq("id", photoId)
    .limit(1);

  const productId = data?.[0]?.product_id as string | undefined;
  if (!productId) return;

  // L'ancienne principale est retirée AVANT que la nouvelle soit posée :
  // un index unique interdit deux principales pour un même produit, et
  // l'ordre inverse ferait échouer la mise à jour.
  await supabase
    .from("product_images")
    .update({ is_primary: false })
    .eq("product_id", productId)
    .eq("is_primary", true);

  await supabase.from("product_images").update({ is_primary: true }).eq("id", photoId);

  revalidatePath(`/admin/produits/${slug}`);
  revalidatePath("/", "layout");
}

/**
 * Sort la boutique du mode « prix de démonstration ».
 *
 * Refusé tant qu'un format actif porte encore un prix provisoire : basculer
 * dans cet état publierait des montants inventés comme s'ils étaient réels.
 */
export async function disableProvisionalPricesAction(): Promise<void> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin")) return;

  const supabase = createAdminClient();
  const { data: remaining } = await supabase
    .from("product_variants")
    .select("id")
    .eq("price_is_provisional", true)
    .eq("is_active", true);

  if ((remaining ?? []).length > 0) return;

  await supabase
    .from("site_settings")
    .update({ allow_provisional_prices: false })
    .eq("id", true);

  await logAdminAction(member.userId, "settings.disable_provisional_prices", "site_settings", null);

  revalidatePath("/admin/produits");
  revalidatePath("/", "layout");
}

/* -------------------------------------------------------------------------- */
/* Équipe                                                                     */
/* -------------------------------------------------------------------------- */

export type TeamState = {
  status: "idle" | "saved" | "created" | "error";
  message?: string;
};

/**
 * Retrouve un compte par son adresse.
 *
 * `auth.users` n'est pas exposée par PostgREST : il faut parcourir l'API
 * d'administration. La recherche s'arrête au bout de quelques pages — si une
 * adresse connue se cache au-delà, la création qui suit échouera proprement
 * avec « déjà inscrite » plutôt que de dérouler toute la clientèle.
 */
async function findUserByEmail(
  email: string,
): Promise<{ id: string; lastSignInAt: string | null } | null> {
  const supabase = createAdminClient();

  for (let page = 1; page <= 10; page += 1) {
    const { data } = await supabase.auth.admin.listUsers({ page, perPage: 200 });
    const users = data?.users ?? [];
    const found = users.find((user) => (user.email ?? "").toLowerCase() === email);
    if (found) return { id: found.id, lastSignInAt: found.last_sign_in_at ?? null };
    if (users.length < 200) return null;
  }

  return null;
}

/**
 * Invite une nouvelle personne : un lien pour poser un mot de passe, jamais
 * un mot de passe.
 *
 * Le lien est fabriqué ici avec la clé de service, puis expédié par Resend
 * avec le gabarit de la marque — comme la réinitialisation, et pour la même
 * raison : le service de courriel intégré de Supabase a un débit trop faible
 * pour qu'on lui confie quoi que ce soit d'important.
 */
async function sendStaffInvite(email: string): Promise<boolean> {
  const site = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") ?? "";
  const supabase = createAdminClient();

  const { data, error } = await supabase.auth.admin.generateLink({
    type: "recovery",
    email,
    options: { redirectTo: `${site}/auth/callback?next=/fr/compte/mot-de-passe` },
  });

  // Le jeton haché plutôt que `action_link`, pour la même raison que la
  // réinitialisation : notre client est en flux PKCE et ne peut pas échanger
  // ce que le point de vérification de Supabase lui renverrait.
  const hashed = data?.properties?.hashed_token;
  const destination = encodeURIComponent("/fr/compte/mot-de-passe");
  const link = hashed
    ? `${site}/auth/callback?token_hash=${hashed}&type=recovery&next=${destination}`
    : null;

  if (error || !link) {
    console.error("Lien d'invitation non généré :", error?.message);
    return false;
  }

  const queued = await queueEmail({
    type: "staff_invite",
    recipientEmail: email,
    locale: "fr",
    data: { recipientName: null, inviteLink: link, expiresIn: "48 heures" },
  });

  return queued !== null;
}

/**
 * Donne un rôle à quelqu'un, en créant son compte s'il n'existe pas encore.
 *
 * Aucun mot de passe n'est fabriqué ni transmis ici : la personne choisit le
 * sien par « Mot de passe oublié ? », depuis l'écran de connexion. Un mot de
 * passe qu'on envoie est un mot de passe qui traîne dans une boîte courriel.
 */
export async function addStaffMemberAction(
  _previous: TeamState,
  formData: FormData,
): Promise<TeamState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin")) {
    return { status: "error", message: "Seul un super administrateur peut le faire." };
  }

  const parsed = z
    .object({ email: z.email().max(254), role: z.enum(ASSIGNABLE_ROLES) })
    .safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    return { status: "error", message: "Adresse ou rôle invalide." };
  }

  const email = parsed.data.email.trim().toLowerCase();
  const supabase = createAdminClient();

  const existing = await findUserByEmail(email);
  let userId = existing?.id ?? null;
  let created = false;

  if (!userId) {
    const { data, error } = await supabase.auth.admin.createUser({
      email,
      // Confirmée d'office : c'est vous qui ajoutez cette personne, elle n'a
      // pas à valider une inscription qu'elle n'a pas demandée. Il lui reste
      // à choisir son mot de passe.
      email_confirm: true,
    });

    if (error || !data.user) {
      console.error("Création du compte du personnel refusée :", error?.message);
      return {
        status: "error",
        message: "Le compte n'a pas pu être créé. Vérifiez l'adresse.",
      };
    }

    userId = data.user.id;
    created = true;
  }

  const { error } = await supabase
    .from("staff_roles")
    .upsert({ user_id: userId, role: parsed.data.role }, { onConflict: "user_id,role" });

  if (error) {
    console.error("Attribution du rôle refusée :", error);
    return { status: "error", message: "Le rôle n'a pas pu être accordé." };
  }

  await logAdminAction(member.userId, "staff.grant", "staff_roles", userId, {
    email,
    role: parsed.data.role,
    created,
  });

  revalidatePath("/admin/equipe");

  // Une personne qui existe déjà et qui ne s'est jamais connectée n'a pas
  // d'autre moyen d'arriver ici qu'une invitation : elle en reçoit une
  // nouvelle, même si son compte date d'une invitation précédente expirée.
  // Une personne qui s'est déjà connectée garde son mot de passe et reçoit
  // seulement le rôle.
  const neverSignedIn = !created && existing !== null && existing.lastSignInAt === null;

  if (!created && !neverSignedIn) return { status: "saved", message: "Rôle accordé." };

  // L'invitation part après le rôle : un courriel qui annonce un accès que la
  // base n'aurait finalement pas accordé serait pire que pas de courriel.
  const invited = await sendStaffInvite(email);

  if (!created) {
    return {
      status: "saved",
      message: invited
        ? `Rôle accordé. Une nouvelle invitation part vers ${email} (valable 48 heures).`
        : "Rôle accordé, mais l'invitation n'est pas partie. Dites-lui d'aller sur " +
          "l'écran de connexion et de cliquer « Mot de passe oublié ? ».",
    };
  }

  return {
    status: "created",
    message: invited
      ? `Compte créé. L'invitation part vers ${email} : cette personne y choisira son mot de passe (valable 48 heures).`
      : "Compte créé, mais l'invitation n'est pas partie. Dites-lui d'aller sur " +
        "l'écran de connexion et de cliquer « Mot de passe oublié ? ».",
  };
}

/**
 * Change le rôle d'un membre : l'ancien est remplacé, pas cumulé.
 *
 * Changer son propre rôle est refusé. C'est le seul garde-fou nécessaire
 * contre le verrouillage : puisque la personne qui agit est elle-même super
 * administratrice et ne peut pas se rétrograder, il en reste toujours au
 * moins une.
 */
export async function setStaffRoleAction(
  _previous: TeamState,
  formData: FormData,
): Promise<TeamState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin")) {
    return { status: "error", message: "Seul un super administrateur peut le faire." };
  }

  const parsed = z
    .object({ userId: z.uuid(), role: z.enum(ASSIGNABLE_ROLES) })
    .safeParse(Object.fromEntries(formData));

  if (!parsed.success) {
    return { status: "error", message: "Membre ou rôle inconnu." };
  }

  if (parsed.data.userId === member.userId) {
    return {
      status: "error",
      message: "Vous ne pouvez pas changer votre propre rôle.",
    };
  }

  const supabase = createAdminClient();

  // Le nouveau rôle est posé avant que les anciens ne tombent : un échec en
  // cours de route laisse la personne avec trop de droits, jamais avec aucun.
  const { error } = await supabase
    .from("staff_roles")
    .upsert(
      { user_id: parsed.data.userId, role: parsed.data.role },
      { onConflict: "user_id,role" },
    );

  if (error) {
    console.error("Changement de rôle refusé :", error);
    return { status: "error", message: "Le rôle n'a pas pu être changé." };
  }

  await supabase
    .from("staff_roles")
    .delete()
    .eq("user_id", parsed.data.userId)
    .neq("role", parsed.data.role);

  await logAdminAction(member.userId, "staff.role", "staff_roles", parsed.data.userId, {
    role: parsed.data.role,
  });

  revalidatePath("/admin/equipe");
  return { status: "saved", message: "Rôle changé." };
}

/** Retire tous les rôles : la personne garde son compte client, pas l'administration. */
export async function revokeStaffAccessAction(formData: FormData): Promise<void> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin")) return;

  const userId = z.uuid().safeParse(formData.get("userId"));
  if (!userId.success || userId.data === member.userId) return;

  const supabase = createAdminClient();
  const { error } = await supabase.from("staff_roles").delete().eq("user_id", userId.data);

  if (error) {
    console.error("Retrait de l'accès refusé :", error);
    return;
  }

  await logAdminAction(member.userId, "staff.revoke", "staff_roles", userId.data);
  revalidatePath("/admin/equipe");
}

export type CityState = { status: "idle" | "saved" | "error"; message?: string };

const cityInput = z.object({
  orderId: z.uuid(),
  city: z
    .string()
    .trim()
    .min(2, "La ville doit compter au moins 2 caractères.")
    .max(80, "Ville trop longue (80 caractères au maximum)."),
});

/**
 * Change la ville d'une commande en cours. Le stock de la commande est déplacé
 * vers l'emplacement de la nouvelle ville (Québec ou Montréal) dans la même
 * transaction : si le stock manque à la nouvelle ville, rien ne change.
 */
export async function updateOrderCityAction(
  _previous: CityState,
  formData: FormData,
): Promise<CityState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = cityInput.safeParse({
    orderId: formData.get("orderId"),
    city: formData.get("city") ?? "",
  });
  if (!parsed.success) {
    return { status: "error", message: parsed.error.issues[0]?.message ?? "Formulaire incomplet." };
  }
  const input = parsed.data;

  const supabase = createAdminClient();
  const { data: order } = await supabase
    .from("orders")
    .select("order_number, city")
    .eq("id", input.orderId)
    .limit(1)
    .maybeSingle();
  if (!order) return { status: "error", message: "Commande introuvable." };

  const previous = (order.city as string | null) ?? "";
  if (previous === input.city) return { status: "saved", message: "Aucune modification." };

  const { error } = await supabase.rpc("set_order_city", {
    p_order_id: input.orderId,
    p_city: input.city,
  });
  if (error) {
    console.error("Changement de ville refusé :", error.message);
    // Les messages de la base sont rédigés pour l'équipe (commande terminée, stock insuffisant).
    const known = ["22023", "P0001", "P0002"].includes(error.code ?? "");
    return {
      status: "error",
      message: known
        ? error.message
        : "La ville n'a pas pu être changée. Réessayez, et prévenez si le problème continue.",
    };
  }

  await logAdminAction(member.userId, "order.city.update", "orders", input.orderId, {
    from: previous || null,
    to: input.city,
  });

  revalidatePath(`/admin/commandes/${order.order_number}`);
  revalidatePath("/admin/commandes");
  revalidatePath("/admin/stocks");

  const stock = stockCodeForCity(input.city) === "QC" ? "Québec" : "Montréal";
  return { status: "saved", message: `Ville enregistrée. Le stock vient maintenant de ${stock}.` };
}

export type SettingsState = { status: "idle" | "saved" | "error"; message?: string };

const announcementInput = z.object({
  text: z
    .string()
    .trim()
    .min(1, "Le texte ne peut pas être vide.")
    .max(160, "Texte trop long (160 caractères au maximum)."),
});

/**
 * Change le texte de la barre d'annonce, en français. L'anglais reste dans les
 * messages de l'application.
 */
export async function updateAnnouncementAction(
  _previous: SettingsState,
  formData: FormData,
): Promise<SettingsState> {
  const member = await getStaffMember();
  if (!member || !hasRole(member, "super_admin", "manager")) {
    return { status: "error", message: "Vous n'avez pas les droits nécessaires." };
  }

  const parsed = announcementInput.safeParse({ text: formData.get("text") ?? "" });
  if (!parsed.success) {
    return { status: "error", message: parsed.error.issues[0]?.message ?? "Formulaire incomplet." };
  }

  const supabase = createAdminClient();
  const { error } = await supabase
    .from("site_settings")
    .update({ announcement_fr: parsed.data.text })
    .eq("id", true);
  if (error) {
    console.error("Texte de l'annonce non enregistré :", error.message);
    return { status: "error", message: "Le texte n'a pas pu être enregistré. Réessayez." };
  }

  await logAdminAction(member.userId, "settings.announcement.update", "site_settings", null, {
    text: parsed.data.text,
  });
  revalidatePath("/", "layout");
  return { status: "saved", message: "Texte enregistré. Il apparaît sur le site dans un instant." };
}
