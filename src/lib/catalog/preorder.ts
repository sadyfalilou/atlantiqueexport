/**
 * Statuts pour lesquels le site n'affiche pas de prix et propose une demande
 * de précommande à la place du panier.
 */
export const PREORDERABLE_STATUSES = ["incoming", "preorder"] as const;

export function isPreorderable(status: string): boolean {
  return (PREORDERABLE_STATUSES as readonly string[]).includes(status);
}

/**
 * Un nom complet compte au moins deux mots, faits de lettres (accents, traits
 * d'union et apostrophes permis). Les envois automatiques, eux, donnent une
 * suite de lettres collées, sans espace.
 */
export function isPlausibleFullName(name: string): boolean {
  const words = name.trim().split(/\s+/);
  if (words.length < 2) return false;
  return words.every((word) => /^[\p{L}][\p{L}\p{M}'’.-]*$/u.test(word));
}

/** Quantité maximale par demande : au-delà, ce n'est plus une précommande de particulier. */
export const MAX_PREORDER_QUANTITY = 10;

/** Délai minimal entre l'affichage du formulaire et son envoi. */
export const MIN_FILL_MILLISECONDS = 3000;
