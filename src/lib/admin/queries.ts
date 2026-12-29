import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { productImageUrl } from "@/lib/catalog/queries";
import type { StaffRole } from "@/lib/admin/roles";
import { stockCodeForCity } from "@/lib/admin/order-city";

/**
 * Lectures de l'administration.
 *
 * Toutes passent par la clé de service, et ne doivent donc être appelées
 * qu'après vérification du rôle — ce dont se charge le layout `(protege)`.
 */

type Row = Record<string, unknown>;

export interface AdminOrder {
  id: string;
  orderNumber: string;
  email: string;
  phone: string | null;
  status: string;
  paymentStatus: string;
  method: string;
  subtotalCents: number;
  deliveryFeeCents: number;
  totalCents: number;
  placedAt: string;
  notes: string | null;
  address: Record<string, string> | null;
  /** Nom saisi à la commande. Absent des ramassages : le formulaire ne le demande pas. */
  customerName: string | null;
  /** Personne qui a vendu la commande, saisie par l'équipe. */
  soldBy: string | null;
  slot: { date: string; startTime: string; endTime: string } | null;
  zoneName: string | null;
  city: string | null;
  /** Emplacement qui sert la commande : Montréal ou Québec. */
  stockCode: "MTL" | "QC";
  items: Array<{
    variantId: string | null;
    name: string;
    sku: string;
    label: string;
    quantity: number;
    unitPriceCents: number;
    lineTotalCents: number;
  }>;
}

const ORDER_SELECT = `
  id, order_number, email, phone, status, payment_status, fulfillment_method,
  subtotal_cents, delivery_fee_cents, total_cents, placed_at, delivery_notes,
  delivery_address, customer_name, sold_by, city,
  slot:delivery_slots(slot_date, start_time, end_time),
  zone:delivery_zones(name),
  pickup:pickup_locations(name, address, stock:stock_locations(code)),
  items:order_items(variant_id, product_name_snapshot, sku_snapshot, unit_label_snapshot,
                    quantity, unit_price_cents, line_total_cents)
`;

const ORDER_SELECT_INNER_SLOT = `
  id, order_number, email, phone, status, payment_status, fulfillment_method,
  subtotal_cents, delivery_fee_cents, total_cents, placed_at, delivery_notes,
  delivery_address, customer_name, sold_by, city,
  slot:delivery_slots!inner(slot_date, start_time, end_time),
  zone:delivery_zones(name),
  pickup:pickup_locations(name, address, stock:stock_locations(code)),
  items:order_items(variant_id, product_name_snapshot, sku_snapshot, unit_label_snapshot,
                    quantity, unit_price_cents, line_total_cents)
`;

/**
 * Emplacement qui sert une commande, comme `location_of_order` en base : la
 * ville enregistrée prime, puis le point de ramassage, puis le code postal G.
 */
function orderStockCode(
  row: Row,
  pickup: Row | null,
  deliveryAddress: Record<string, string> | null,
): "MTL" | "QC" {
  const city = row.city as string | null;
  if (city) return stockCodeForCity(city);
  if (row.fulfillment_method === "pickup") {
    const stock = pickup?.stock as Row | null;
    return (stock?.code as "MTL" | "QC" | undefined) ?? "MTL";
  }
  const postal = String(deliveryAddress?.postalCode ?? "").toUpperCase();
  return row.fulfillment_method === "shipping" && postal.startsWith("G") ? "QC" : "MTL";
}

function toOrder(row: Row): AdminOrder {
  const slot = row.slot as Row | null;
  const zone = row.zone as Row | null;
  const pickup = row.pickup as Row | null;
  const pickupAddress = (pickup?.address as Record<string, string> | null) ?? null;
  const deliveryAddress = (row.delivery_address as Record<string, string> | null) ?? null;

  return {
    id: row.id as string,
    orderNumber: row.order_number as string,
    email: row.email as string,
    phone: (row.phone as string | null) ?? null,
    status: row.status as string,
    paymentStatus: row.payment_status as string,
    method: row.fulfillment_method as string,
    subtotalCents: row.subtotal_cents as number,
    deliveryFeeCents: row.delivery_fee_cents as number,
    totalCents: row.total_cents as number,
    placedAt: row.placed_at as string,
    notes: (row.delivery_notes as string | null) ?? null,
    address: (row.delivery_address as Record<string, string> | null) ?? null,
    soldBy: (row.sold_by as string | null) ?? null,
    customerName:
      (row.customer_name as string | null) ??
      (row.delivery_address as Record<string, string> | null)?.fullName ??
      null,
    slot: slot
      ? {
          date: slot.slot_date as string,
          startTime: String(slot.start_time).slice(0, 5),
          endTime: String(slot.end_time).slice(0, 5),
        }
      : null,
    zoneName: (zone?.name as string | undefined) ?? null,
    stockCode: orderStockCode(row, pickup, deliveryAddress),
    // Ville enregistrée sur la commande ; sinon celle du point de ramassage, ou de l'adresse de livraison.
    city:
      (row.city as string | null) ??
      (row.fulfillment_method === "pickup"
        ? (pickupAddress?.city ?? null)
        : (deliveryAddress?.city ?? null)),
    items: ((row.items as Row[] | null) ?? []).map((item) => ({
      variantId: (item.variant_id as string | null) ?? null,
      name: item.product_name_snapshot as string,
      sku: item.sku_snapshot as string,
      label: item.unit_label_snapshot as string,
      quantity: item.quantity as number,
      unitPriceCents: item.unit_price_cents as number,
      lineTotalCents: item.line_total_cents as number,
    })),
  };
}

/**
 * Ce qui reste à préparer.
 *
 * Une commande passe de `confirmed` à `preparing` dès qu'on s'en occupe, mais
 * elle n'est pas préparée pour autant. Les deux statuts forment un seul
 * ensemble, et le compteur du tableau de bord comme la liste s'y réfèrent —
 * sans quoi une commande comptée reste introuvable.
 */
export const TO_PREPARE_STATUSES = ["confirmed", "preparing"];

export async function getOrders(filter?: {
  status?: string | string[];
  paymentStatus?: string;
  method?: string;
  /** Restreint aux commandes dont le créneau tombe ce jour-là. */
  slotDate?: string;
}): Promise<AdminOrder[]> {
  const supabase = createAdminClient();

  // Filtrer sur une colonne de la table jointe exige `!inner` : sans lui,
  // PostgREST renvoie toutes les commandes, y compris celles sans créneau,
  // au lieu de les écarter. Les deux formes sont écrites en toutes lettres —
  // une chaîne construite à la volée ferait perdre le typage du résultat.
  let request = supabase
    .from("orders")
    .select(filter?.slotDate ? ORDER_SELECT_INNER_SLOT : ORDER_SELECT);

  if (Array.isArray(filter?.status)) {
    request = request.in("status", filter.status);
  } else if (filter?.status) {
    request = request.eq("status", filter.status);
  }

  if (filter?.method) request = request.eq("fulfillment_method", filter.method);
  if (filter?.slotDate) request = request.eq("delivery_slots.slot_date", filter.slotDate);
  if (filter?.paymentStatus) request = request.eq("payment_status", filter.paymentStatus);

  const { data } = await request.order("placed_at", { ascending: false }).limit(200);
  return ((data ?? []) as Row[]).map(toOrder);
}

export async function getOrderByNumber(orderNumber: string): Promise<AdminOrder | null> {
  const supabase = createAdminClient();
  const { data } = await supabase
    .from("orders")
    .select(ORDER_SELECT)
    .eq("order_number", orderNumber)
    .limit(1);

  const row = ((data ?? []) as Row[])[0];
  return row ? toOrder(row) : null;
}

export interface TopSeller {
  sku: string;
  name: string;
  label: string;
  quantity: number;
  revenueCents: number;
}

export interface DashboardFigures {
  pendingPayment: number;
  toPrepare: number;
  todayPickups: number;
  todayDeliveries: number;
  paidRevenueCents: number;
  lowStock: Array<{ sku: string; name: string; available: number; threshold: number }>;
  /** Formats les plus vendus sur les trente derniers jours. */
  topSellers: TopSeller[];
  /** Nombre de jours réellement couverts par ce classement. */
  topSellersDays: number;
  pendingBusiness: number;
}

/** Fenêtre du classement des ventes. Assez longue pour lisser une semaine creuse. */
const TOP_SELLERS_DAYS = 30;

export async function getDashboard(): Promise<DashboardFigures> {
  const supabase = createAdminClient();
  const today = new Date().toISOString().slice(0, 10);
  const since = new Date(
    Date.now() - TOP_SELLERS_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();

  const [pending, toPrepare, slotsToday, paid, stock, sold, business] = await Promise.all([
    supabase.from("orders").select("id").eq("payment_status", "pending"),
    supabase.from("orders").select("id").in("status", TO_PREPARE_STATUSES),
    supabase
      .from("orders")
      .select("id, fulfillment_method, slot:delivery_slots!inner(slot_date)")
      .eq("delivery_slots.slot_date", today),
    supabase.from("orders").select("total_cents").eq("payment_status", "paid"),
    supabase
      .from("stock_levels")
      .select(
        "quantity_available, low_stock_threshold, variant:product_variants(sku, product:products(name_fr))",
      )
      .order("quantity_available")
      .limit(200),
    // `!inner` restreint aux lignes dont la commande est payée : une commande
    // en attente de virement n'est pas une vente, et une commande annulée ne
    // doit pas gonfler le classement.
    supabase
      .from("order_items")
      .select(
        "product_name_snapshot, sku_snapshot, unit_label_snapshot, quantity, line_total_cents, order:orders!inner(payment_status, placed_at)",
      )
      .eq("orders.payment_status", "paid")
      .gte("orders.placed_at", since)
      .limit(2000),
    supabase.from("business_accounts").select("id").eq("status", "pending"),
  ]);

  const todayRows = (slotsToday.data ?? []) as Row[];

  const lowStock = ((stock.data ?? []) as Row[])
    .filter(
      (row) =>
        (row.quantity_available as number) <= (row.low_stock_threshold as number),
    )
    .slice(0, 10)
    .map((row) => {
      const variant = row.variant as Row | null;
      const product = variant?.product as Row | null;
      return {
        sku: (variant?.sku as string) ?? "",
        name: (product?.name_fr as string) ?? "",
        available: row.quantity_available as number,
        threshold: row.low_stock_threshold as number,
      };
    });

  // Le classement s'agrège par SKU et non par produit : savoir que le format
  // 1 kg part deux fois plus vite que le 250 g change quoi commander, là où un
  // total par produit ne dirait rien d'utile.
  const byVariant = new Map<string, TopSeller>();
  for (const row of (sold.data ?? []) as Row[]) {
    const sku = (row.sku_snapshot as string) ?? "";
    const entry = byVariant.get(sku) ?? {
      sku,
      name: (row.product_name_snapshot as string) ?? "",
      label: (row.unit_label_snapshot as string) ?? "",
      quantity: 0,
      revenueCents: 0,
    };
    entry.quantity += (row.quantity as number) ?? 0;
    entry.revenueCents += (row.line_total_cents as number) ?? 0;
    byVariant.set(sku, entry);
  }

  const topSellers = [...byVariant.values()]
    .sort((a, b) => b.quantity - a.quantity || b.revenueCents - a.revenueCents)
    .slice(0, 8);

  return {
    pendingPayment: (pending.data ?? []).length,
    toPrepare: (toPrepare.data ?? []).length,
    todayPickups: todayRows.filter((r) => r.fulfillment_method === "pickup").length,
    todayDeliveries: todayRows.filter((r) => r.fulfillment_method === "local_delivery")
      .length,
    paidRevenueCents: ((paid.data ?? []) as Row[]).reduce(
      (total, row) => total + ((row.total_cents as number) ?? 0),
      0,
    ),
    lowStock,
    topSellers,
    topSellersDays: TOP_SELLERS_DAYS,
    pendingBusiness: (business.data ?? []).length,
  };
}

/* -------------------------------------------------------------------------- */
/* Produits et prix                                                            */
/* -------------------------------------------------------------------------- */

export interface AdminVariant {
  id: string;
  sku: string;
  label: string;
  retailPriceCents: number;
  compareAtPriceCents: number | null;
  salePriceCents: number | null;
  isOnSale: boolean;
  wholesalePriceCents: number | null;
  priceIsProvisional: boolean;
  isActive: boolean;
  available: number;
}

export interface AdminPhoto {
  id: string;
  url: string;
  storagePath: string;
  altFr: string;
  altEn: string;
  isPrimary: boolean;
  position: number;
}

export interface AdminProduct {
  id: string;
  slug: string;
  name: string;
  categoryName: string | null;
  isPublished: boolean;
  hasProvisionalPrice: boolean;
  variants: AdminVariant[];
  photos: AdminPhoto[];
  /** Champs modifiables depuis la fiche. */
  fields: {
    nameFr: string;
    nameEn: string;
    shortDescriptionFr: string;
    shortDescriptionEn: string;
    descriptionFr: string;
    descriptionEn: string;
    storageFr: string;
    storageEn: string;
    categoryId: string | null;
    brandId: string | null;
    originCountry: string;
    temperatureClass: string;
    availabilityStatus: string;
    allergens: string[];
    isFeatured: boolean;
    isNew: boolean;
  };
}

const ADMIN_PRODUCT_SELECT = `
  id, slug, name_fr, name_en, published_at,
  short_description_fr, short_description_en,
  description_fr, description_en, storage_fr, storage_en,
  origin_country, temperature_class, allergens, is_featured, is_new,
  category_id, brand_id,
  category:categories(name_fr),
  images:product_images(id, storage_path, alt_fr, alt_en, position, is_primary),
  variants:product_variants(
    id, sku, label_fr, retail_price_cents, compare_at_price_cents,
    sale_price_cents, is_on_sale,
    wholesale_price_cents, price_is_provisional, is_active, position,
    stock:stock_levels(quantity_available)
  )
`;

function toAdminProduct(row: Row): AdminProduct {
  const category = row.category as Row | null;
  const variants = ((row.variants as Row[] | null) ?? [])
    .sort((a, b) => (a.position as number) - (b.position as number))
    .map((variant) => {
      const stock = variant.stock as Row | Row[] | null;
      const entry = Array.isArray(stock) ? stock[0] : stock;
      return {
        id: variant.id as string,
        sku: variant.sku as string,
        label: (variant.label_fr as string) ?? "",
        retailPriceCents: variant.retail_price_cents as number,
        compareAtPriceCents: (variant.compare_at_price_cents as number | null) ?? null,
        salePriceCents: (variant.sale_price_cents as number | null) ?? null,
        isOnSale: Boolean(variant.is_on_sale),
        wholesalePriceCents: (variant.wholesale_price_cents as number | null) ?? null,
        priceIsProvisional: Boolean(variant.price_is_provisional),
        isActive: variant.is_active !== false,
        available: (entry?.quantity_available as number | undefined) ?? 0,
      };
    });

  const photos = ((row.images as Row[] | null) ?? [])
    .map((image) => ({
      id: image.id as string,
      storagePath: image.storage_path as string,
      url: productImageUrl(image.storage_path as string),
      altFr: (image.alt_fr as string | null) ?? "",
      altEn: (image.alt_en as string | null) ?? "",
      isPrimary: Boolean(image.is_primary),
      position: (image.position as number) ?? 0,
    }))
    .sort(
      (a, b) =>
        Number(b.isPrimary) - Number(a.isPrimary) || a.position - b.position,
    );

  return {
    id: row.id as string,
    slug: row.slug as string,
    name: (row.name_fr as string) ?? "",
    categoryName: (category?.name_fr as string | undefined) ?? null,
    isPublished: row.published_at != null,
    hasProvisionalPrice: variants.some((v) => v.isActive && v.priceIsProvisional),
    variants,
    photos,
    fields: {
      nameFr: (row.name_fr as string | null) ?? "",
      nameEn: (row.name_en as string | null) ?? "",
      shortDescriptionFr: (row.short_description_fr as string | null) ?? "",
      shortDescriptionEn: (row.short_description_en as string | null) ?? "",
      descriptionFr: (row.description_fr as string | null) ?? "",
      descriptionEn: (row.description_en as string | null) ?? "",
      storageFr: (row.storage_fr as string | null) ?? "",
      storageEn: (row.storage_en as string | null) ?? "",
      categoryId: (row.category_id as string | null) ?? null,
      brandId: (row.brand_id as string | null) ?? null,
      originCountry: (row.origin_country as string | null) ?? "",
      temperatureClass: (row.temperature_class as string | null) ?? "ambient",
      availabilityStatus: (row.availability_status as string | null) ?? "in_stock",
      allergens: (row.allergens as string[] | null) ?? [],
      isFeatured: Boolean(row.is_featured),
      isNew: Boolean(row.is_new),
    },
  };
}

export async function getAdminProducts(): Promise<AdminProduct[]> {
  const supabase = createAdminClient();
  const { data } = await supabase
    .from("products")
    .select(ADMIN_PRODUCT_SELECT)
    .order("name_fr")
    .limit(500);

  return ((data ?? []) as Row[]).map(toAdminProduct);
}

export async function getAdminProduct(slug: string): Promise<AdminProduct | null> {
  const supabase = createAdminClient();
  const { data } = await supabase
    .from("products")
    .select(ADMIN_PRODUCT_SELECT)
    .eq("slug", slug)
    .limit(1);

  const row = ((data ?? []) as Row[])[0];
  return row ? toAdminProduct(row) : null;
}

/**
 * Combien de formats attendent encore un vrai prix, et le site est-il
 * toujours en mode « prix de démonstration ». Sert à savoir s'il est possible
 * de basculer la boutique en mode réel.
 */
export async function getPricingReadiness(): Promise<{
  provisionalCount: number;
  allowProvisional: boolean;
}> {
  const supabase = createAdminClient();
  const [variants, settings] = await Promise.all([
    supabase
      .from("product_variants")
      .select("id")
      .eq("price_is_provisional", true)
      .eq("is_active", true),
    supabase.from("site_settings").select("allow_provisional_prices").limit(1),
  ]);

  return {
    provisionalCount: (variants.data ?? []).length,
    allowProvisional: Boolean(
      ((settings.data ?? []) as Row[])[0]?.allow_provisional_prices,
    ),
  };
}

/** Listes déroulantes du formulaire de création d'un produit. */
export async function getProductFormOptions(): Promise<{
  categories: Array<{ id: string; name: string }>;
  brands: Array<{ id: string; name: string }>;
}> {
  const supabase = createAdminClient();
  const [categories, brands] = await Promise.all([
    supabase
      .from("categories")
      .select("id, name_fr, is_virtual")
      .order("position"),
    supabase.from("brands").select("id, name").order("name"),
  ]);

  return {
    // Les catégories virtuelles — « Nouveautés », « Promotions » — sont des vues
    // calculées, pas des rayons : on ne peut pas y ranger un produit.
    categories: ((categories.data ?? []) as Row[])
      .filter((row) => !row.is_virtual)
      .map((row) => ({ id: row.id as string, name: row.name_fr as string })),
    brands: ((brands.data ?? []) as Row[]).map((row) => ({
      id: row.id as string,
      name: row.name as string,
    })),
  };
}

/* -------------------------------------------------------------------------- */
/* Catégories et marques                                                       */
/* -------------------------------------------------------------------------- */

export interface AdminCategory {
  id: string;
  slug: string;
  nameFr: string;
  nameEn: string;
  descriptionFr: string;
  descriptionEn: string;
  position: number;
  isActive: boolean;
  showInMegaMenu: boolean;
  isVirtual: boolean;
  productCount: number;
}

export async function getAdminCategories(): Promise<AdminCategory[]> {
  const supabase = createAdminClient();
  const [categories, products] = await Promise.all([
    supabase.from("categories").select("*").order("position"),
    supabase.from("products").select("category_id"),
  ]);

  // Compté ici plutôt qu'en base : savoir combien de produits une catégorie
  // porte change ce qu'on ose en faire, et l'information doit être visible
  // avant de la désactiver.
  const counts = new Map<string, number>();
  for (const row of (products.data ?? []) as Row[]) {
    const id = row.category_id as string | null;
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  return ((categories.data ?? []) as Row[]).map((row) => ({
    id: row.id as string,
    slug: row.slug as string,
    nameFr: (row.name_fr as string | null) ?? "",
    nameEn: (row.name_en as string | null) ?? "",
    descriptionFr: (row.description_fr as string | null) ?? "",
    descriptionEn: (row.description_en as string | null) ?? "",
    position: (row.position as number) ?? 0,
    isActive: row.is_active !== false,
    showInMegaMenu: Boolean(row.show_in_mega_menu),
    isVirtual: Boolean(row.is_virtual),
    productCount: counts.get(row.id as string) ?? 0,
  }));
}

export interface AdminBrand {
  id: string;
  slug: string;
  name: string;
  descriptionFr: string;
  descriptionEn: string;
  originCountry: string;
  isActive: boolean;
  isPartner: boolean;
  productCount: number;
}

export async function getAdminBrands(): Promise<AdminBrand[]> {
  const supabase = createAdminClient();
  const [brands, products] = await Promise.all([
    supabase.from("brands").select("*").order("name"),
    supabase.from("products").select("brand_id"),
  ]);

  const counts = new Map<string, number>();
  for (const row of (products.data ?? []) as Row[]) {
    const id = row.brand_id as string | null;
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  return ((brands.data ?? []) as Row[]).map((row) => ({
    id: row.id as string,
    slug: row.slug as string,
    name: (row.name as string | null) ?? "",
    descriptionFr: (row.description_fr as string | null) ?? "",
    descriptionEn: (row.description_en as string | null) ?? "",
    originCountry: (row.origin_country as string | null) ?? "",
    isActive: row.is_active !== false,
    isPartner: Boolean(row.is_partner),
    productCount: counts.get(row.id as string) ?? 0,
  }));
}

/* -------------------------------------------------------------------------- */
/* Pages institutionnelles                                                     */
/* -------------------------------------------------------------------------- */

export interface AdminPage {
  id: string;
  slug: string;
  titleFr: string;
  titleEn: string;
  bodyFr: string;
  bodyEn: string;
  isPublished: boolean;
  isDraftLegal: boolean;
  updatedAt: string;
  /** Nombre de « [à confirmer] » restants, les deux langues confondues. */
  pendingCount: number;
}

const PLACEHOLDER = /\[(?:à confirmer|to confirm)\]/g;

function toAdminPage(row: Row): AdminPage {
  const bodyFr = (row.body_fr as string | null) ?? "";
  const bodyEn = (row.body_en as string | null) ?? "";

  return {
    id: row.id as string,
    slug: row.slug as string,
    titleFr: (row.title_fr as string | null) ?? "",
    titleEn: (row.title_en as string | null) ?? "",
    bodyFr,
    bodyEn,
    isPublished: Boolean(row.is_published),
    isDraftLegal: Boolean(row.is_draft_legal),
    updatedAt: row.updated_at as string,
    pendingCount:
      (bodyFr.match(PLACEHOLDER) ?? []).length + (bodyEn.match(PLACEHOLDER) ?? []).length,
  };
}

export async function getAdminPages(): Promise<AdminPage[]> {
  const supabase = createAdminClient();
  const { data } = await supabase.from("pages").select("*").order("slug");
  return ((data ?? []) as Row[]).map(toAdminPage);
}

export async function getAdminPage(slug: string): Promise<AdminPage | null> {
  const supabase = createAdminClient();
  const { data } = await supabase.from("pages").select("*").eq("slug", slug).limit(1);
  const row = ((data ?? []) as Row[])[0];
  return row ? toAdminPage(row) : null;
}

/* -------------------------------------------------------------------------- */
/* Zones de livraison                                                          */
/* -------------------------------------------------------------------------- */

export interface AdminDeliveryZone {
  id: string;
  name: string;
  /** Préfixes de codes postaux, ex. « H1, H2 ». */
  postalPrefixes: string[];
  feeCents: number;
  freeThresholdCents: number | null;
  minOrderCents: number;
  allowedTemperatures: string[];
  position: number;
  isActive: boolean;
  /** Commandes livrées dans cette zone, pour mesurer ce qu'on modifie. */
  orderCount: number;
}

export async function getDeliveryZones(): Promise<AdminDeliveryZone[]> {
  const supabase = createAdminClient();
  const [zones, orders] = await Promise.all([
    supabase.from("delivery_zones").select("*").order("position"),
    supabase.from("orders").select("delivery_zone_id"),
  ]);

  const counts = new Map<string, number>();
  for (const row of (orders.data ?? []) as Row[]) {
    const id = row.delivery_zone_id as string | null;
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  return ((zones.data ?? []) as Row[]).map((row) => ({
    id: row.id as string,
    name: (row.name as string) ?? "",
    postalPrefixes: (row.postal_prefixes as string[] | null) ?? [],
    feeCents: (row.fee_cents as number) ?? 0,
    freeThresholdCents: (row.free_shipping_threshold_cents as number | null) ?? null,
    minOrderCents: (row.min_order_cents as number) ?? 0,
    allowedTemperatures: (row.allowed_temperature_classes as string[] | null) ?? [],
    position: (row.position as number) ?? 0,
    isActive: row.is_active !== false,
    orderCount: counts.get(row.id as string) ?? 0,
  }));
}

/* -------------------------------------------------------------------------- */
/* Zones d'expédition                                                          */
/* -------------------------------------------------------------------------- */

export interface AdminShippingZone {
  id: string;
  name: string;
  countryCode: string;
  regionCodes: string[];
  feeCents: number;
  freeThresholdCents: number | null;
  position: number;
  isActive: boolean;
}

/** Les destinations, inactives comprises — l'administration les voit toutes. */
export async function getShippingZones(): Promise<AdminShippingZone[]> {
  const supabase = createAdminClient();
  const { data } = await supabase.from("shipping_zones").select("*").order("position");

  return ((data ?? []) as Row[]).map((row) => ({
    id: row.id as string,
    name: (row.name as string) ?? "",
    countryCode: (row.country_code as string) ?? "",
    regionCodes: (row.region_codes as string[] | null) ?? [],
    feeCents: (row.fee_cents as number) ?? 0,
    freeThresholdCents: (row.free_threshold_cents as number | null) ?? null,
    position: (row.position as number) ?? 0,
    isActive: row.is_active !== false,
  }));
}

/* -------------------------------------------------------------------------- */
/* Ramassage et créneaux                                                       */
/* -------------------------------------------------------------------------- */

export interface AdminPickupLocation {
  id: string;
  name: string;
  line1: string;
  line2: string;
  city: string;
  province: string;
  postalCode: string;
  hoursNote: string;
  instructionsFr: string;
  instructionsEn: string;
  isActive: boolean;
  /** Créneaux à venir : sans eux, le point reste invisible du client. */
  upcomingSlots: number;
}

export async function getPickupLocations(): Promise<AdminPickupLocation[]> {
  const supabase = createAdminClient();
  const today = new Date().toISOString().slice(0, 10);

  const [locations, slots] = await Promise.all([
    supabase.from("pickup_locations").select("*").order("name"),
    supabase
      .from("delivery_slots")
      .select("pickup_location_id")
      .eq("is_active", true)
      .gte("slot_date", today),
  ]);

  const counts = new Map<string, number>();
  for (const row of (slots.data ?? []) as Row[]) {
    const id = row.pickup_location_id as string | null;
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  return ((locations.data ?? []) as Row[]).map((row) => {
    const address = (row.address ?? {}) as Record<string, unknown>;
    const hours = (row.opening_hours ?? {}) as Record<string, unknown>;
    return {
      id: row.id as string,
      name: (row.name as string) ?? "",
      line1: (address.line1 as string) ?? "",
      line2: (address.line2 as string) ?? "",
      city: (address.city as string) ?? "",
      province: (address.province as string) ?? "QC",
      postalCode: (address.postalCode as string) ?? "",
      hoursNote: (hours.note as string) ?? "",
      instructionsFr: (row.instructions_fr as string | null) ?? "",
      instructionsEn: (row.instructions_en as string | null) ?? "",
      isActive: row.is_active !== false,
      upcomingSlots: counts.get(row.id as string) ?? 0,
    };
  });
}

export interface AdminSlot {
  id: string;
  method: string;
  date: string;
  startTime: string;
  endTime: string;
  capacity: number;
  booked: number;
  isActive: boolean;
  targetName: string;
}

/**
 * Les créneaux à venir. Le passé n'est pas montré : on ne rouvre pas hier, et
 * la liste resterait illisible au bout de quelques semaines.
 */
export async function getUpcomingSlots(): Promise<AdminSlot[]> {
  const supabase = createAdminClient();
  const today = new Date().toISOString().slice(0, 10);

  const { data } = await supabase
    .from("delivery_slots")
    .select(
      `id, method, slot_date, start_time, end_time, capacity, booked_count, is_active,
       zone:delivery_zones(name), pickup:pickup_locations(name)`,
    )
    .gte("slot_date", today)
    .order("slot_date")
    .order("start_time")
    .limit(400);

  return ((data ?? []) as Row[]).map((row) => ({
    id: row.id as string,
    method: row.method as string,
    date: row.slot_date as string,
    startTime: String(row.start_time).slice(0, 5),
    endTime: String(row.end_time).slice(0, 5),
    capacity: row.capacity as number,
    booked: (row.booked_count as number) ?? 0,
    isActive: row.is_active !== false,
    targetName:
      (((row.zone as Row | null)?.name as string | undefined) ??
        ((row.pickup as Row | null)?.name as string | undefined)) ??
      "",
  }));
}

/* -------------------------------------------------------------------------- */
/* Arrivages                                                                   */
/* -------------------------------------------------------------------------- */

export interface AdminShipmentItem {
  id: string;
  variantId: string;
  sku: string;
  label: string;
  productName: string;
  plannedQuantity: number;
  reservedQuantity: number;
  remainingQuantity: number;
  depositCents: number;
}

export interface AdminShipment {
  id: string;
  code: string;
  titleFr: string;
  titleEn: string;
  notesFr: string;
  notesEn: string;
  originCountry: string;
  status: string;
  etaDate: string;
  reservationDeadline: string;
  isPublished: boolean;
  items: AdminShipmentItem[];
}

const ADMIN_SHIPMENT_SELECT = `
  id, code, title_fr, title_en, notes_fr, notes_en, origin_country, status,
  eta_date, reservation_deadline, is_published,
  items:shipment_items(
    id, variant_id, planned_quantity, reserved_quantity, remaining_quantity, deposit_cents,
    variant:product_variants(sku, label_fr, product:products(name_fr))
  )
`;

function toAdminShipment(row: Row): AdminShipment {
  return {
    id: row.id as string,
    code: row.code as string,
    titleFr: (row.title_fr as string) ?? "",
    titleEn: (row.title_en as string) ?? "",
    notesFr: (row.notes_fr as string | null) ?? "",
    notesEn: (row.notes_en as string | null) ?? "",
    originCountry: (row.origin_country as string | null) ?? "",
    status: row.status as string,
    etaDate: (row.eta_date as string | null) ?? "",
    reservationDeadline: (row.reservation_deadline as string | null) ?? "",
    isPublished: Boolean(row.is_published),
    items: ((row.items as Row[] | null) ?? []).map((item) => {
      const variant = item.variant as Row | null;
      const product = variant?.product as Row | null;
      return {
        id: item.id as string,
        variantId: item.variant_id as string,
        sku: (variant?.sku as string) ?? "",
        label: (variant?.label_fr as string) ?? "",
        productName: (product?.name_fr as string) ?? "",
        plannedQuantity: item.planned_quantity as number,
        reservedQuantity: item.reserved_quantity as number,
        remainingQuantity: item.remaining_quantity as number,
        depositCents: (item.deposit_cents as number) ?? 0,
      };
    }),
  };
}

export async function getAdminShipments(): Promise<AdminShipment[]> {
  const supabase = createAdminClient();
  const { data } = await supabase
    .from("shipments")
    // Les arrivages sans date d'arrivée passent en dernier plutôt que d'ouvrir
    // la liste : ce sont des brouillons, pas ce qui arrive bientôt.
    .select(ADMIN_SHIPMENT_SELECT)
    .order("eta_date", { ascending: true, nullsFirst: false })
    .limit(100);

  return ((data ?? []) as Row[]).map(toAdminShipment);
}

export async function getAdminShipment(code: string): Promise<AdminShipment | null> {
  const supabase = createAdminClient();
  const { data } = await supabase
    .from("shipments")
    .select(ADMIN_SHIPMENT_SELECT)
    .eq("code", code)
    .limit(1);

  const row = ((data ?? []) as Row[])[0];
  return row ? toAdminShipment(row) : null;
}

export interface AdminReservation {
  id: string;
  email: string;
  phone: string | null;
  quantity: number;
  status: string;
  createdAt: string;
  productName: string;
  label: string;
}

/**
 * Le carnet de réservations d'un arrivage.
 *
 * Sans lui, la colonne « Réservé » donnerait un nombre sans savoir à qui
 * écrire quand la marchandise arrive.
 */
export async function getShipmentReservations(
  shipmentId: string,
): Promise<AdminReservation[]> {
  const supabase = createAdminClient();
  const { data } = await supabase
    .from("reservations")
    .select(
      `id, email, phone, quantity, status, created_at,
       item:shipment_items!inner(
         shipment_id,
         variant:product_variants(label_fr, product:products(name_fr))
       )`,
    )
    .eq("shipment_items.shipment_id", shipmentId)
    .order("created_at", { ascending: false })
    .limit(500);

  return ((data ?? []) as Row[]).map((row) => {
    const item = row.item as Row | null;
    const variant = item?.variant as Row | null;
    const product = variant?.product as Row | null;
    return {
      id: row.id as string,
      email: (row.email as string) ?? "",
      phone: (row.phone as string | null) ?? null,
      quantity: row.quantity as number,
      status: row.status as string,
      createdAt: row.created_at as string,
      productName: (product?.name_fr as string) ?? "",
      label: (variant?.label_fr as string) ?? "",
    };
  });
}

/** Tous les formats actifs, pour le sélecteur d'ajout à un arrivage. */
export async function getVariantOptions(): Promise<
  Array<{ variantId: string; sku: string; label: string; name: string }>
> {
  const supabase = createAdminClient();
  const { data } = await supabase
    .from("product_variants")
    .select("id, sku, label_fr, is_active, product:products(name_fr)")
    .eq("is_active", true)
    .limit(500);

  return ((data ?? []) as Row[])
    .map((row) => ({
      variantId: row.id as string,
      sku: (row.sku as string) ?? "",
      label: (row.label_fr as string) ?? "",
      name: ((row.product as Row | null)?.name_fr as string) ?? "",
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "fr") || a.label.localeCompare(b.label, "fr"));
}

/* -------------------------------------------------------------------------- */
/* Demandes de compte professionnel                                            */
/* -------------------------------------------------------------------------- */

export interface BusinessRequest {
  id: string;
  companyName: string;
  businessNumber: string | null;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  /** Les produits et volumes que le client a décrits. */
  notes: string | null;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  updatedAt: string;
}

/**
 * Les demandes, les plus anciennes en attente d'abord.
 *
 * L'ordre est délibéré : une demande qui traîne depuis trois semaines est plus
 * urgente que celle de ce matin, et le tri par date de création seule les
 * mélangerait avec les dossiers déjà tranchés.
 */
export async function getBusinessRequests(): Promise<BusinessRequest[]> {
  const supabase = createAdminClient();
  const { data } = await supabase
    .from("business_accounts")
    .select(
      "id, company_name, business_number, contact_name, contact_email, contact_phone, notes, status, created_at, updated_at",
    )
    .order("created_at", { ascending: false })
    .limit(200);

  const rows = ((data ?? []) as Row[]).map((row) => ({
    id: row.id as string,
    companyName: row.company_name as string,
    businessNumber: (row.business_number as string | null) ?? null,
    contactName: (row.contact_name as string | null) ?? null,
    contactEmail: (row.contact_email as string | null) ?? null,
    contactPhone: (row.contact_phone as string | null) ?? null,
    notes: (row.notes as string | null) ?? null,
    status: (row.status as BusinessRequest["status"]) ?? "pending",
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  }));

  return rows.sort((a, b) => {
    if (a.status === "pending" && b.status !== "pending") return -1;
    if (b.status === "pending" && a.status !== "pending") return 1;
    return a.status === "pending"
      ? a.createdAt.localeCompare(b.createdAt)
      : b.updatedAt.localeCompare(a.updatedAt);
  });
}

/* -------------------------------------------------------------------------- */
/* Recettes                                                                    */
/* -------------------------------------------------------------------------- */

export interface AdminRecipe {
  id: string;
  slug: string;
  titleFr: string;
  titleEn: string;
  descriptionFr: string;
  descriptionEn: string;
  prepTimeMinutes: number;
  cookTimeMinutes: number;
  servings: number;
  /** Une ligne par entrée, « français | anglais » — la forme saisie. */
  ingredientsText: string;
  stepsText: string;
  isPublished: boolean;
  imageUrl: string | null;
  ingredientCount: number;
  stepCount: number;
}

/** `[{fr, en}]` → « français | anglais », une ligne par entrée. */
function linesToText(value: unknown): string {
  if (!Array.isArray(value)) return "";
  return value
    .map((entry) => {
      if (typeof entry === "string") return entry;
      const row = (entry ?? {}) as Record<string, unknown>;
      const fr = typeof row.fr === "string" ? row.fr : "";
      const en = typeof row.en === "string" ? row.en : "";
      return en && en !== fr ? `${fr} | ${en}` : fr;
    })
    .filter(Boolean)
    .join("\n");
}

function toAdminRecipe(row: Row): AdminRecipe {
  const ingredients = Array.isArray(row.ingredients) ? row.ingredients : [];
  const steps = Array.isArray(row.steps) ? row.steps : [];

  return {
    id: row.id as string,
    slug: row.slug as string,
    titleFr: (row.title_fr as string | null) ?? "",
    titleEn: (row.title_en as string | null) ?? "",
    descriptionFr: (row.description_fr as string | null) ?? "",
    descriptionEn: (row.description_en as string | null) ?? "",
    prepTimeMinutes: (row.prep_time_minutes as number) ?? 0,
    cookTimeMinutes: (row.cook_time_minutes as number) ?? 0,
    servings: (row.servings as number) ?? 0,
    ingredientsText: linesToText(row.ingredients),
    stepsText: linesToText(row.steps),
    isPublished: Boolean(row.is_published),
    imageUrl: (row.image_url as string | null) ?? null,
    ingredientCount: ingredients.length,
    stepCount: steps.length,
  };
}

export async function getAdminRecipes(): Promise<AdminRecipe[]> {
  const supabase = createAdminClient();
  const { data } = await supabase.from("recipes").select("*").order("title_fr");
  return ((data ?? []) as Row[]).map(toAdminRecipe);
}

export async function getAdminRecipe(slug: string): Promise<AdminRecipe | null> {
  const supabase = createAdminClient();
  const { data } = await supabase.from("recipes").select("*").eq("slug", slug).limit(1);
  const row = ((data ?? []) as Row[])[0];
  return row ? toAdminRecipe(row) : null;
}

export interface StaffEntry {
  userId: string;
  email: string;
  roles: StaffRole[];
  lastSignInAt: string | null;
  createdAt: string;
}

/**
 * L'équipe : qui porte un rôle, et depuis quand.
 *
 * Les adresses vivent dans `auth.users`, que PostgREST n'expose pas. Elles
 * sont donc relues une par une par l'API d'administration — l'équipe se
 * compte en unités, pas en milliers, et cela évite de parcourir toute la
 * clientèle pour retrouver quelques personnes.
 */
export async function getStaffDirectory(): Promise<StaffEntry[]> {
  const supabase = createAdminClient();
  const { data } = await supabase.from("staff_roles").select("user_id, role");

  const roles = new Map<string, StaffRole[]>();
  for (const row of (data ?? []) as Row[]) {
    const id = row.user_id as string;
    roles.set(id, [...(roles.get(id) ?? []), row.role as StaffRole]);
  }

  const entries = await Promise.all(
    [...roles].map(async ([userId, list]) => {
      const { data: found } = await supabase.auth.admin.getUserById(userId);
      return {
        userId,
        email: found?.user?.email ?? "(compte supprimé)",
        roles: list,
        lastSignInAt: found?.user?.last_sign_in_at ?? null,
        createdAt: found?.user?.created_at ?? "",
      };
    }),
  );

  return entries.sort((a, b) => a.email.localeCompare(b.email, "fr"));
}

export interface AdminPreorder {
  id: string;
  productName: string;
  productSlug: string;
  variantLabel: string;
  customerName: string;
  email: string | null;
  phone: string | null;
  quantity: number;
  note: string | null;
  status: string;
  createdAt: string;
}

/** Demandes de précommande, les plus récentes d'abord. */
export async function getPreorders(): Promise<AdminPreorder[]> {
  const supabase = createAdminClient();
  const { data } = await supabase
    .from("preorder_requests")
    .select(
      `id, customer_name, email, phone, quantity, note, status, created_at,
       product:products(name_fr, slug), variant:product_variants(label_fr)`,
    )
    .order("created_at", { ascending: false })
    .limit(500);

  return ((data ?? []) as Row[]).map((row) => {
    const product = row.product as Row | null;
    const variant = row.variant as Row | null;
    return {
      id: row.id as string,
      productName: (product?.name_fr as string | undefined) ?? "Produit",
      productSlug: (product?.slug as string | undefined) ?? "",
      variantLabel: (variant?.label_fr as string | undefined) ?? "",
      customerName: row.customer_name as string,
      email: (row.email as string | null) ?? null,
      phone: (row.phone as string | null) ?? null,
      quantity: row.quantity as number,
      note: (row.note as string | null) ?? null,
      status: row.status as string,
      createdAt: row.created_at as string,
    };
  });
}

export interface SalesRow {
  sku: string;
  name: string;
  label: string;
  quantity: number;
  amountCents: number;
}

export interface SalesReport {
  rows: SalesRow[];
  totalQuantity: number;
  totalCents: number;
  orderCount: number;
}

/**
 * Ventes par format, sur les commandes réellement payées et non annulées.
 * « Encaissé » ne compte donc ni les commandes en attente de virement, ni les
 * annulées. Les dates sont celles de la commande, en jours entiers (UTC).
 */
export async function getSalesByProduct(filter: { from?: string; to?: string }): Promise<SalesReport> {
  const supabase = createAdminClient();
  let request = supabase
    .from("order_items")
    .select(
      `sku_snapshot, product_name_snapshot, unit_label_snapshot, quantity, line_total_cents,
       order:orders!inner(id, payment_status, status, placed_at)`,
    )
    .eq("order.payment_status", "paid")
    .neq("order.status", "cancelled");

  if (filter.from) request = request.gte("order.placed_at", `${filter.from}T00:00:00Z`);
  if (filter.to) {
    const end = new Date(`${filter.to}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() + 1);
    request = request.lt("order.placed_at", end.toISOString());
  }

  const { data } = await request;
  const items = (data ?? []) as Row[];

  const bySku = new Map<string, SalesRow>();
  const orderIds = new Set<string>();
  for (const item of items) {
    const sku = item.sku_snapshot as string;
    const order = item.order as Row | null;
    if (order?.id) orderIds.add(order.id as string);
    const current =
      bySku.get(sku) ??
      { sku, name: item.product_name_snapshot as string, label: (item.unit_label_snapshot as string) ?? "", quantity: 0, amountCents: 0 };
    current.quantity += item.quantity as number;
    current.amountCents += item.line_total_cents as number;
    bySku.set(sku, current);
  }

  const rows = [...bySku.values()].sort((a, b) => b.amountCents - a.amountCents);
  return {
    rows,
    totalQuantity: rows.reduce((sum, row) => sum + row.quantity, 0),
    totalCents: rows.reduce((sum, row) => sum + row.amountCents, 0),
    orderCount: orderIds.size,
  };
}

export interface SalesOverviewRow extends SalesRow {
  published: boolean;
  /** Quantité physique restante, toutes ventes confondues. */
  remaining: number;
}

/**
 * Vue par format : les ventes de la période, plus les formats qui n'ont rien
 * vendu (quantité 0) et le stock restant. On garde les formats en ligne, ceux
 * qui ont du stock et ceux qui ont vendu ; les brouillons vides restent cachés.
 */
export async function getSalesOverview(filter: { from?: string; to?: string }): Promise<SalesOverviewRow[]> {
  const supabase = createAdminClient();
  const [sales, { data: variants }] = await Promise.all([
    getSalesByProduct(filter),
    supabase
      .from("product_variants")
      .select(
        `sku, label_fr, is_active,
         product:products(name_fr, published_at),
         stock:stock_levels(quantity_on_hand)`,
      )
      .eq("is_active", true),
  ]);

  const soldBySku = new Map(sales.rows.map((row) => [row.sku, row]));
  const overview: SalesOverviewRow[] = [];

  for (const variant of (variants ?? []) as Row[]) {
    const product = variant.product as Row | null;
    const stock = variant.stock as Row | Row[] | null;
    const stockRow = Array.isArray(stock) ? stock[0] : stock;
    const remaining = (stockRow?.quantity_on_hand as number | undefined) ?? 0;
    const published = Boolean(product?.published_at);
    const sku = variant.sku as string;
    const sold = soldBySku.get(sku);

    if (!published && remaining === 0 && !sold) continue;

    overview.push({
      sku,
      name: (product?.name_fr as string | undefined) ?? "",
      label: (variant.label_fr as string | undefined) ?? "",
      quantity: sold?.quantity ?? 0,
      amountCents: sold?.amountCents ?? 0,
      published,
      remaining,
    });
  }

  return overview.sort((a, b) => b.amountCents - a.amountCents || a.name.localeCompare(b.name, "fr"));
}

export interface LotSalesRow {
  key: string;
  /** Identifiant du lot, ou null pour le stock sans lot. */
  lotId: string | null;
  variantId: string;
  lotCode: string | null;
  expiresAt: string | null;
  name: string;
  label: string;
  sku: string;
  received: number;
  sold: number;
  remaining: number;
  amountCents: number;
}

/**
 * Ventes par lot : chaque prélèvement de stock est rattaché à son lot ; son
 * montant est le prix unitaire de la ligne de commande fois la quantité
 * prélevée. Même périmètre que les ventes : commandes payées, non annulées.
 */
export async function getSalesByLot(filter: { from?: string; to?: string }): Promise<LotSalesRow[]> {
  const supabase = createAdminClient();

  let movementRequest = supabase
    .from("stock_movements")
    .select(
      `id, lot_id, variant_id, order_id, quantity_delta,
       order:orders!inner(payment_status, status, placed_at)`,
    )
    .eq("movement_type", "sale")
    .eq("order.payment_status", "paid")
    .neq("order.status", "cancelled");
  if (filter.from) movementRequest = movementRequest.gte("order.placed_at", `${filter.from}T00:00:00Z`);
  if (filter.to) {
    const end = new Date(`${filter.to}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() + 1);
    movementRequest = movementRequest.lt("order.placed_at", end.toISOString());
  }

  const [{ data: movements }, { data: lots }, { data: variants }] = await Promise.all([
    movementRequest,
    supabase
      .from("inventory_lots")
      .select("id, variant_id, lot_code, expires_at, quantity_received, quantity_on_hand"),
    supabase
      .from("product_variants")
      .select("id, sku, label_fr, product:products(name_fr)"),
  ]);

  const variantById = new Map(
    ((variants ?? []) as Row[]).map((v) => [
      v.id as string,
      {
        sku: v.sku as string,
        label: (v.label_fr as string) ?? "",
        name: ((v.product as Row | null)?.name_fr as string | undefined) ?? "",
      },
    ]),
  );

  // Prix unitaire par ligne de commande : montant de la ligne divisé par la quantité.
  const orderIds = [...new Set(((movements ?? []) as Row[]).map((m) => m.order_id as string))];
  const unitPrice = new Map<string, number>();
  if (orderIds.length > 0) {
    const { data: lines } = await supabase
      .from("order_items")
      .select("order_id, variant_id, quantity, line_total_cents")
      .in("order_id", orderIds);
    const totals = new Map<string, { cents: number; qty: number }>();
    for (const line of (lines ?? []) as Row[]) {
      const key = `${line.order_id}|${line.variant_id}`;
      const t = totals.get(key) ?? { cents: 0, qty: 0 };
      t.cents += line.line_total_cents as number;
      t.qty += line.quantity as number;
      totals.set(key, t);
    }
    for (const [key, t] of totals) if (t.qty > 0) unitPrice.set(key, t.cents / t.qty);
  }

  const rows = new Map<string, LotSalesRow>();
  const lotById = new Map(((lots ?? []) as Row[]).map((l) => [l.id as string, l]));

  const ensureRow = (lotId: string | null, variantId: string): LotSalesRow => {
    const key = lotId ?? `nolot|${variantId}`;
    const existing = rows.get(key);
    if (existing) return existing;
    const variant = variantById.get(variantId);
    const lot = lotId ? lotById.get(lotId) : undefined;
    const row: LotSalesRow = {
      key,
      lotId,
      variantId,
      lotCode: (lot?.lot_code as string | null) ?? null,
      expiresAt: (lot?.expires_at as string | null) ?? null,
      name: variant?.name ?? "",
      label: variant?.label ?? "",
      sku: variant?.sku ?? "",
      received: (lot?.quantity_received as number | undefined) ?? 0,
      sold: 0,
      remaining: (lot?.quantity_on_hand as number | undefined) ?? 0,
      amountCents: 0,
    };
    rows.set(key, row);
    return row;
  };

  for (const m of (movements ?? []) as Row[]) {
    const variantId = m.variant_id as string;
    const lotId = (m.lot_id as string | null) ?? null;
    const qty = -(m.quantity_delta as number);
    const row = ensureRow(lotId, variantId);
    row.sold += qty;
    row.amountCents += Math.round(qty * (unitPrice.get(`${m.order_id}|${variantId}`) ?? 0));
  }

  // Les lots sans ventes restent visibles, pour voir ce qu'il reste à vendre.
  for (const lot of (lots ?? []) as Row[]) ensureRow(lot.id as string, lot.variant_id as string);

  return [...rows.values()].sort(
    (a, b) => (a.expiresAt ?? "9999").localeCompare(b.expiresAt ?? "9999") || a.name.localeCompare(b.name, "fr"),
  );
}

export interface LotCustomerRow {
  orderId: string;
  orderNumber: string;
  placedAt: string;
  customerName: string | null;
  email: string | null;
  phone: string | null;
  quantity: number;
}

/**
 * Clients ayant reçu un format donné issu d'un lot donné : utile en cas de
 * rappel. Ne prend que les commandes payées et non annulées, sur toutes les
 * périodes, et seulement les prélèvements déjà rattachés au lot.
 */
export async function getLotCustomers(lotId: string | null, variantId: string): Promise<LotCustomerRow[]> {
  const supabase = createAdminClient();
  let request = supabase
    .from("stock_movements")
    .select(
      `quantity_delta, order_id,
       order:orders!inner(order_number, placed_at, customer_name, email, phone, payment_status, status)`,
    )
    .eq("movement_type", "sale")
    .eq("variant_id", variantId)
    .eq("order.payment_status", "paid")
    .neq("order.status", "cancelled");
  request = lotId ? request.eq("lot_id", lotId) : request.is("lot_id", null);

  const { data } = await request;
  const byOrder = new Map<string, LotCustomerRow>();
  for (const row of (data ?? []) as Row[]) {
    const order = row.order as Row;
    const orderId = row.order_id as string;
    const current =
      byOrder.get(orderId) ??
      {
        orderId,
        orderNumber: order.order_number as string,
        placedAt: order.placed_at as string,
        customerName: (order.customer_name as string | null) ?? null,
        email: (order.email as string | null) ?? null,
        phone: (order.phone as string | null) ?? null,
        quantity: 0,
      };
    current.quantity += -(row.quantity_delta as number);
    byOrder.set(orderId, current);
  }
  return [...byOrder.values()].sort((a, b) => b.placedAt.localeCompare(a.placedAt));
}

export interface EditableVariant {
  id: string;
  sku: string;
  name: string;
  label: string;
  unitPriceCents: number;
}

/** Formats actifs, pour ajouter un article à une commande. */
export async function getEditableVariants(): Promise<EditableVariant[]> {
  const supabase = createAdminClient();
  const { data } = await supabase
    .from("product_variants")
    .select("id, sku, label_fr, retail_price_cents, product:products(name_fr)")
    .eq("is_active", true);
  return ((data ?? []) as Row[])
    .map((row) => ({
      id: row.id as string,
      sku: row.sku as string,
      name: ((row.product as Row | null)?.name_fr as string | undefined) ?? "",
      label: (row.label_fr as string) ?? "",
      unitPriceCents: row.retail_price_cents as number,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "fr") || a.label.localeCompare(b.label, "fr"));
}

/** Montant déjà encaissé pour une commande. */
export async function getOrderPaidCents(orderId: string): Promise<number> {
  const supabase = createAdminClient();
  const { data } = await supabase
    .from("payments")
    .select("amount_cents")
    .eq("order_id", orderId)
    .eq("status", "paid");
  return ((data ?? []) as Row[]).reduce((sum, row) => sum + (row.amount_cents as number), 0);
}
