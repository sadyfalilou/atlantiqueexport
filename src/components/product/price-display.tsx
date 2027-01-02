import { formatPrice, formatUnitPrice } from "@/lib/utils";
import { currentPriceCents, isOnSale } from "@/lib/catalog/sale";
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
  saleLabel,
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
  /** Étiquette affichée quand le format est en solde. */
  saleLabel?: string;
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

  // En solde : le prix barré est le prix de détail. Sinon, le prix barré
  // éventuel d'une promotion.
  const onSale = isOnSale(variant);
  const crossed = onSale
    ? variant.retailPriceCents
    : variant.compareAtPriceCents != null && variant.compareAtPriceCents > variant.retailPriceCents
      ? variant.compareAtPriceCents
      : null;

  // Prix au kilo : celui du format de référence, comme sur la carte.
  const perKg = unitVariant ?? variant;
  const unitPrice = perKg.isVariableWeight
    ? `${formatPrice(perKg.pricePerKgCents ?? 0, locale)}/kg`
    : formatUnitPrice(currentPriceCents(perKg), perKg.netWeightG, locale);

  // Structure fixe, pour que les cartes d'une même rangée restent alignées :
  // prix, puis ligne « ancien prix + étiquette » (toujours présente), puis prix au kilo.
  return (
    <div>
      <div className="flex flex-wrap items-baseline gap-x-2">
        {showFrom ? (
          <span className="text-xs text-muted">{fromLabel}</span>
        ) : null}
        <span className="tabular text-lg font-bold text-forest-900 lg:text-[1.375rem]">
          {formatPrice(currentPriceCents(variant), locale)}
        </span>
      </div>
      <div className="mt-0.5 flex min-h-[1.25rem] items-center gap-2">
        {crossed != null ? (
          <span className="tabular text-sm text-muted line-through">
            {formatPrice(crossed, locale)}
          </span>
        ) : null}
        {onSale && saleLabel ? (
          <span className="rounded-sm bg-mango-700 px-1.5 py-0.5 text-xs font-semibold text-white">
            {saleLabel}
          </span>
        ) : null}
      </div>
      {unitPrice ? (
        <p className="tabular mt-0.5 text-xs text-muted">{unitPrice}</p>
      ) : null}
    </div>
  );
}
