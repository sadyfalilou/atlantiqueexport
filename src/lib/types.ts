/**
 * Types du domaine Atlantique Export.
 *
 * Ils reflètent volontairement le schéma PostgreSQL décrit dans
 * docs/02-ARCHITECTURE.md. Tant que la base Supabase n'est pas en place
 * (lot 2), les mêmes types sont alimentés par les données de démonstration ;
 * le remplacement se fera dans src/lib/catalog/ sans toucher aux composants.
 */

export type Locale = "fr" | "en";

/** Texte traduisible — en base : deux colonnes `_fr` et `_en`. */
export interface LocalizedText {
  fr: string;
  en: string;
}

/** Détermine les modes de réception possibles (voir lib/fulfillment). */
export type TemperatureClass = "ambient" | "fresh" | "refrigerated" | "frozen";

export type FulfillmentMethod = "pickup" | "local_delivery" | "shipping";

/**
 * Statut fiscal. Au Canada la majorité des produits d'épicerie de base est
 * détaxée ; collations et boissons sont généralement taxables.
 * À faire valider par un comptable avant la mise en production.
 */
export type TaxClass = "zero_rated" | "standard";

export type StockStatus =
  | "in_stock"
  | "low_stock"
  | "out_of_stock"
  | "coming_soon"
  | "preorder"
  | "incoming";

export type SaleUnit =
  | "unit"
  | "bag"
  | "pack"
  | "kg"
  | "lb"
  | "case"
  | "carton";

export interface Category {
  id: string;
  slug: string;
  name: LocalizedText;
  description?: LocalizedText;
  /** Catégorie de navigation qui pointe vers une route dédiée (nouveautés, promotions). */
  isVirtual?: boolean;
  href?: string;
  parentId?: string | null;
  position: number;
  showInMegaMenu: boolean;
}

export interface Brand {
  id: string;
  slug: string;
  name: string;
  description?: LocalizedText;
  originCountry?: string;
  isPartner: boolean;
}

export interface ProductVariant {
  id: string;
  sku: string;
  label: LocalizedText;
  saleUnit: SaleUnit;
  /** Poids net en grammes lorsqu'il est fixe. */
  netWeightG: number | null;
  /** Produit dont le prix dépend du poids réel (poisson entier, par exemple). */
  isVariableWeight: boolean;
  minWeightG?: number;
  maxWeightG?: number;
  pricePerKgCents?: number;
  /** Prix particulier, en cents CAD. */
  retailPriceCents: number;
  /** Prix barré, pour une promotion. */
  compareAtPriceCents?: number | null;
  /** Prix de solde, réglé par format. Ne sert que si `isOnSale` est vrai. */
  salePriceCents?: number | null;
  isOnSale?: boolean;
  /** Prix professionnel — jamais servi à un compte non approuvé. */
  wholesalePriceCents?: number | null;
  /** Vrai tant que le prix affiché est une valeur de démonstration. */
  priceIsProvisional?: boolean;
  /** Quantité disponible à la vente, calculée en base (détenu moins réservé). */
  availableQuantity?: number;
  /** Disponible à chaque emplacement : Montréal et Québec. */
  availableByLocation?: { MTL: number; QC: number };
  minQty: number;
  stepQty: number;
}

/** Options de découpe, activées produit par produit. */
export interface PreparationOption {
  code: "whole" | "scaled" | "gutted" | "cleaned" | "steaks" | "fillets";
  label: LocalizedText;
  priceDeltaCents: number;
  prepTimeMinutes: number;
  isDefault: boolean;
}

export interface Product {
  id: string;
  slug: string;
  name: LocalizedText;
  shortDescription: LocalizedText;
  description?: LocalizedText;
  categorySlug: string;
  brandSlug?: string | null;
  originCountry: string;
  temperatureClass: TemperatureClass;
  taxClass: TaxClass;
  stockStatus: StockStatus;
  variants: ProductVariant[];
  preparationOptions?: PreparationOption[];
  imageUrl?: string | null;
  /** Texte alternatif de la photo, dans les deux langues. */
  imageAlt?: LocalizedText | null;
  /** Toutes les photos, la principale en tête. Les cartes n'en montrent
      qu'une ; la fiche les montre toutes. */
  images?: Array<{ url: string; alt: LocalizedText }>;
  tags: string[];
  allergens: string[];
  ingredients?: LocalizedText;
  storage?: LocalizedText;
  isFeatured: boolean;
  isNew: boolean;
  isWholesaleOnly?: boolean;
}

export type ShipmentStatus =
  | "announced"
  | "reservations_open"
  | "in_transit"
  | "arrived"
  | "preparing"
  | "available"
  | "completed"
  | "delayed"
  | "cancelled";

export interface Shipment {
  id: string;
  code: string;
  title: LocalizedText;
  originCountry: string;
  status: ShipmentStatus;
  etaDate: string;
  reservationDeadline: string;
  notes: LocalizedText;
  items: Array<{
    /** Identifiant de la ligne d'arrivage : ce qu'on réserve. */
    itemId: string;
    variantId: string;
    productSlug: string;
    /** Nom et format déjà traduits : la ligne se lit sans requête de plus. */
    name: LocalizedText;
    label: LocalizedText;
    plannedQuantity: number;
    reservedQuantity: number;
    remainingQuantity: number;
    depositCents: number;
  }>;
}

/**
 * Une ligne d'ingrédient ou une étape, dans les deux langues.
 *
 * `variantSku` est facultatif et prépare le « ajouter les ingrédients au
 * panier » : quand il désigne un format du catalogue, la ligne devient
 * cliquable. Sans lui, l'ingrédient reste du texte — un litre d'eau ou une
 * pincée de sel n'a pas à figurer au catalogue.
 */
export interface RecipeLine {
  fr: string;
  en: string;
  variantSku?: string | null;
}

export interface Recipe {
  id: string;
  slug: string;
  title: LocalizedText;
  description: LocalizedText;
  prepTimeMinutes: number;
  cookTimeMinutes: number;
  servings: number;
  ingredients: RecipeLine[];
  steps: RecipeLine[];
  productSlugs: string[];
  imageUrl?: string | null;
}
