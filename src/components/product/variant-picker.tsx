"use client";

import { useState } from "react";
import { Info } from "lucide-react";
import { useTranslations } from "next-intl";
import { AddToCartForm } from "@/components/cart/add-to-cart-form";
import { PreorderForm } from "@/components/product/preorder-form";
import { formatPrice, formatUnitPrice } from "@/lib/utils";
import { currentPriceCents, isOnSale } from "@/lib/catalog/sale";
import type { Locale, ProductVariant } from "@/lib/types";

/**
 * Choix du format, et prix qui suit.
 *
 * Chaque format a son propre prix et son propre stock : changer de format
 * met donc à jour le montant, le prix au kilo et la quantité maximale que le
 * formulaire d'ajout acceptera.
 */
export function VariantPicker({
  productId,
  variants,
  locale,
  preorderable = false,
}: {
  productId: string;
  variants: ProductVariant[];
  locale: Locale;
  /** Produit en arrivage ou en précommande : pas de prix, demande à la place du panier. */
  preorderable?: boolean;
}) {
  const t = useTranslations("product");
  const [selectedId, setSelectedId] = useState(variants[0]?.id);

  const selected = variants.find((v) => v.id === selectedId) ?? variants[0];
  if (!selected) return null;

  // Sans prix fixé (ou produit en arrivage), pas de prix au kilo non plus.
  const priceHidden = preorderable || selected.retailPriceCents <= 0;
  // Prix au kilo : celui du format de référence (le plus grand format à poids
  // fixe), le même que sur la carte. Il ne change pas selon le format choisi.
  const reference =
    variants
      .filter((v) => v.netWeightG && v.netWeightG > 0)
      .reduce<ProductVariant | undefined>(
        (largest, current) =>
          !largest || (current.netWeightG ?? 0) > (largest.netWeightG ?? 0) ? current : largest,
        undefined,
      ) ?? selected;
  const unitPrice = (() => {
    if (priceHidden) return null;
    if (reference.isVariableWeight) {
      return `${formatPrice(reference.pricePerKgCents ?? 0, locale)}/kg`;
    }
    return formatUnitPrice(currentPriceCents(reference), reference.netWeightG, locale);
  })();

  // En solde : le prix barré est le prix de détail. Sinon, le prix barré d'une promotion.
  const onSale = isOnSale(selected);
  const hasDeal =
    onSale ||
    (selected.compareAtPriceCents != null &&
      selected.compareAtPriceCents > selected.retailPriceCents);
  const crossedCents = onSale ? selected.retailPriceCents : (selected.compareAtPriceCents ?? 0);

  return (
    <div>
      {variants.length > 1 ? (
        <fieldset>
          <legend className="text-sm font-semibold text-forest-900">
            {t("chooseFormat")}
          </legend>
          <div className="mt-3 flex flex-wrap gap-2">
            {variants.map((variant) => {
              const isSelected = variant.id === selected.id;
              return (
                <button
                  key={variant.id}
                  type="button"
                  onClick={() => setSelectedId(variant.id)}
                  aria-pressed={isSelected}
                  className={`inline-flex h-11 items-center rounded-md border-2 px-4 text-sm font-semibold transition-colors ${
                    isSelected
                      ? "border-forest-800 bg-forest-50 text-forest-900"
                      : "border-line-strong text-forest-900 hover:border-forest-600"
                  }`}
                >
                  {variant.label[locale]}
                </button>
              );
            })}
          </div>
        </fieldset>
      ) : (
        <p className="text-sm text-muted">{selected.label[locale]}</p>
      )}

      <div className="mt-6 flex flex-wrap items-baseline gap-3">
        {!priceHidden ? (
          <span className="tabular font-display text-[2rem] font-semibold text-forest-900">
            {formatPrice(currentPriceCents(selected), locale)}
          </span>
        ) : (
          <span className="font-display text-[1.5rem] font-semibold text-forest-800">
            {t("priceComing")}
          </span>
        )}
        {hasDeal ? (
          <span className="tabular text-lg text-muted line-through">
            {formatPrice(crossedCents, locale)}
          </span>
        ) : null}
        {onSale && !priceHidden ? (
          <span className="rounded-sm bg-mango-700 px-2 py-1 text-sm font-semibold text-white">
            {t("onSale")}
          </span>
        ) : null}
        {unitPrice ? (
          <span className="tabular text-sm text-muted">{unitPrice}</span>
        ) : null}
      </div>

      {selected.isVariableWeight ? (
        <p className="mt-2 text-sm text-muted">{t("billedAtMaxWeight")}</p>
      ) : null}

      {selected.priceIsProvisional ? (
        <p className="mt-2 inline-flex items-center gap-1.5 text-sm text-warning">
          <Info aria-hidden="true" className="size-4" />
          {t("provisionalPrice")}
        </p>
      ) : null}

      {/* La quantité maximale suit le format choisi : chaque variante a son
          propre stock. */}
      {selected.availableByLocation && !preorderable ? (
        <ul className="mt-4 space-y-1 text-sm">
          {(["MTL", "QC"] as const).map((code) => {
            const count = selected.availableByLocation?.[code] ?? 0;
            const place = code === "MTL" ? t("placeMontreal") : t("placeQuebec");
            return (
              <li key={code} className={count > 0 ? "text-forest-900" : "font-semibold text-danger"}>
                {count > 0 ? t("stockAt", { place, count }) : t("outAt", { place })}
              </li>
            );
          })}
        </ul>
      ) : null}

      {preorderable ? (
        <PreorderForm key={selected.id} productId={productId} variantId={selected.id} locale={locale} />
      ) : (
        <AddToCartForm
          key={selected.id}
          variantId={selected.id}
          maxQuantity={selected.availableQuantity ?? 0}
        />
      )}
    </div>
  );
}
