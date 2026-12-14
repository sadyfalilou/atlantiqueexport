/**
 * Statuts pour lesquels le site n'affiche pas de prix et propose une demande
 * de précommande à la place du panier.
 */
export const PREORDERABLE_STATUSES = ["incoming", "preorder"] as const;

export function isPreorderable(status: string): boolean {
  return (PREORDERABLE_STATUSES as readonly string[]).includes(status);
}
