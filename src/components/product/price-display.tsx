import { formatPrice, formatUnitPrice } from "@/lib/utils";
import type { Locale, ProductVariant } from "@/lib/types";

/**
 * Affiche le prix de vente, le prix barré éventuel et le prix rapporté au
 * kilo — obligatoire pour comparer honnêtement des formats différents.
 */
export function PriceDisplay({
  variant,
  locale,
  fromLabel,
  comingLabel,
  hidePrice = false,
  showFrom = false,
  unitVariant,
}: {
  variant: ProductVariant;
  locale: Locale;
  fromLabel: string;
  /** Affiché à la place du prix tant qu'il n'est pas fixé (0 $). */
  comingLabel: string;
  /** Produit annoncé en arrivage : on ne montre pas de prix, même fixé. */
  hidePrice?: boolean;
  showFrom?: boolean;
  /** Format dont le prix au kilo est affiché, s'il diffère de `variant`. */
  unitVariant?: ProductVariant;
}) {
  // Un prix nul signifie « pas encore fixé » : on ne l'affiche jamais comme
  // « 0,00 $ », ni son prix au kilo.
  if (hidePrice || variant.retailPriceCents <= 0) {
    return (
      <div>
        <span className="text-lg font-semibold text-forest-800 lg:text-[1.125rem]">
          {comingLabel}
        </span>
      </div>
    );
  }

  const hasDeal =
    variant.compareAtPriceCents != null &&
    variant.compareAtPriceCents > variant.retailPriceCents;

  const perKg = unitVariant ?? variant;
  const unitPrice = perKg.isVariableWeight
    ? `${formatPrice(perKg.pricePerKgCents ?? 0, locale)}/kg`
    : formatUnitPrice(perKg.retailPriceCents, perKg.netWeightG, locale);

  return (
    <div>
      <div className="flex flex-wrap items-baseline gap-2">
        {showFrom ? (
          <span className="text-xs text-muted">{fromLabel}</span>
        ) : null}
        <span className="tabular text-lg font-bold text-forest-900 lg:text-[1.375rem]">
          {formatPrice(variant.retailPriceCents, locale)}
        </span>
        {hasDeal ? (
          <span className="tabular text-sm text-muted line-through">
            {formatPrice(variant.compareAtPriceCents ?? 0, locale)}
          </span>
        ) : null}
      </div>
      {unitPrice ? (
        <p className="tabular mt-0.5 text-xs text-muted">{unitPrice}</p>
      ) : null}
    </div>
  );
}
