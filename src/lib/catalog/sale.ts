/**
 * Prix de solde, réglé par format.
 *
 * Un format est en solde seulement s'il est coché ET qu'un prix de solde est
 * saisi. Dans ce cas, c'est le prix de solde qui se paie ; le prix de détail
 * reste affiché barré à côté.
 */
export interface SaleFields {
  retailPriceCents: number;
  salePriceCents?: number | null;
  isOnSale?: boolean;
}

export function isOnSale(variant: SaleFields): boolean {
  return (
    Boolean(variant.isOnSale) &&
    variant.salePriceCents != null &&
    variant.salePriceCents > 0
  );
}

/** Le prix que le client paie : le prix de solde si le format est en solde. */
export function currentPriceCents(variant: SaleFields): number {
  return isOnSale(variant)
    ? (variant.salePriceCents as number)
    : variant.retailPriceCents;
}
