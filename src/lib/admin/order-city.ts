/**
 * Emplacement de stock d'une commande selon sa ville : Québec prend au stock
 * de Québec, toute autre ville au stock de Montréal. La même règle est
 * appliquée en base par `set_order_city` et `location_of_order`.
 */
export function stockCodeForCity(city: string): "QC" | "MTL" {
  const normalized = city.trim().toLocaleLowerCase("fr");
  return normalized === "québec" || normalized === "quebec" ? "QC" : "MTL";
}
