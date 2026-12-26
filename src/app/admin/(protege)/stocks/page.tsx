import type { Metadata } from "next";
import { AlertTriangle } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { getStaffMember, hasRole } from "@/lib/supabase/auth";
import { StockMovementForm } from "@/components/admin/stock-movement-form";
import { StockTransferForm } from "@/components/admin/stock-transfer-form";
import { StockThresholdForm } from "@/components/admin/stock-threshold-form";
import { ListFilter } from "@/components/admin/list-filter";
import { matches } from "@/lib/admin/search";

export const metadata: Metadata = { title: "Stocks" };
export const dynamic = "force-dynamic";

type Row = Record<string, unknown>;

/**
 * État des stocks, et saisie des mouvements.
 *
 * Aucune quantité ne s'écrit directement : tout passe par un mouvement daté,
 * signé et motivé. Écrire un total à la main ferait perdre l'historique, qui
 * est précisément ce qui permet de comprendre un écart d'inventaire.
 */
export default async function AdminStockPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q : "";
  // Vue d'un seul emplacement : seules ses colonnes s'affichent.
  const lieu = params.lieu === "quebec" ? "QC" : params.lieu === "montreal" ? "MTL" : null;

  const supabase = createAdminClient();
  const { data } = await supabase
    .from("stock_levels")
    .select(
      `quantity_on_hand, quantity_reserved, quantity_available, low_stock_threshold,
       variant:product_variants(id, sku, label_fr, product:products(name_fr))`,
    )
    .order("quantity_available")
    .limit(500);

  // Vendu : sorties de stock liées aux ventes (commandes livrées), toutes périodes.
  const { data: sales } = await supabase
    .from("stock_movements")
    .select("variant_id, quantity_delta")
    .eq("movement_type", "sale")
    .limit(10000);
  const soldByVariant = new Map<string, number>();
  for (const sale of (sales ?? []) as Row[]) {
    const id = sale.variant_id as string;
    soldByVariant.set(id, (soldByVariant.get(id) ?? 0) - (sale.quantity_delta as number));
  }

  // Détail par emplacement : disponible = détenu − réservé, à chaque endroit.
  const { data: locationLevels } = await supabase
    .from("stock_location_levels")
    .select("variant_id, quantity_on_hand, quantity_reserved, opening_quantity, location:stock_locations(code)")
    .limit(5000);
  type Scope = { onHand: number; reserved: number; opening: number };
  const EMPTY_SCOPE: Scope = { onHand: 0, reserved: 0, opening: 0 };
  const byLocation = new Map<string, { MTL: Scope; QC: Scope }>();
  for (const level of (locationLevels ?? []) as Row[]) {
    const location = level.location as Row | null;
    const code = (location?.code as "MTL" | "QC" | undefined) ?? "MTL";
    const entry = byLocation.get(level.variant_id as string) ?? {
      MTL: EMPTY_SCOPE,
      QC: EMPTY_SCOPE,
    };
    entry[code] = {
      onHand: level.quantity_on_hand as number,
      reserved: level.quantity_reserved as number,
      opening: (level.opening_quantity as number) ?? 0,
    };
    byLocation.set(level.variant_id as string, entry);
  }

  const allRows = ((data ?? []) as Row[]).map((row) => {
    const variant = row.variant as Row | null;
    const product = variant?.product as Row | null;
    const id = (variant?.id as string) ?? "";
    const loc = byLocation.get(id) ?? { MTL: EMPTY_SCOPE, QC: EMPTY_SCOPE };
    const scope = lieu ? loc[lieu] : null;
    return {
      variantId: id,
      sku: (variant?.sku as string) ?? "",
      label: (variant?.label_fr as string) ?? "",
      name: (product?.name_fr as string) ?? "",
      onHand: scope ? scope.onHand : (row.quantity_on_hand as number),
      // Départ : le stock de départ de l'emplacement affiché, ou la somme des deux.
      opening: scope ? scope.opening : loc.MTL.opening + loc.QC.opening,
      sold: soldByVariant.get(id) ?? 0,
      montreal: loc.MTL.onHand - loc.MTL.reserved,
      quebec: loc.QC.onHand - loc.QC.reserved,
      reserved: scope ? scope.reserved : (row.quantity_reserved as number),
      available: scope
        ? scope.onHand - scope.reserved
        : (row.quantity_available as number),
      threshold: row.low_stock_threshold as number,
    };
  });

  // Tri alphabétique : produit, puis format.
  const sorted = [...allRows].sort(
    (a, b) => a.name.localeCompare(b.name, "fr") || a.label.localeCompare(b.label, "fr"),
  );
  const rows = sorted.filter((row) => matches(query, row.name, row.label, row.sku));
  // Le tableau ne montre que les formats détenus. Les formulaires gardent tous
  // les formats, pour pouvoir réceptionner un format épuisé.
  const held = rows.filter((row) => row.onHand > 0);
  const low = held.filter((row) => row.available <= row.threshold).length;

  const [member, movements] = await Promise.all([
    getStaffMember(),
    supabase
      .from("stock_movements")
      .select(
        `id, movement_type, quantity_delta, reason, created_at,
         variant:product_variants(sku, label_fr, product:products(name_fr))`,
      )
      .order("created_at", { ascending: false })
      .limit(40),
  ]);

  const canEdit = member != null && hasRole(member, "super_admin", "manager");

  const movementLabels: Record<string, string> = {
    reception: "Réception",
    adjustment: "Ajustement",
    loss: "Perte",
    return: "Retour",
    sale: "Vente",
    reservation: "Réservation",
    release: "Libération",
    transfer: "Transfert",
  };

  const history = ((movements.data ?? []) as Row[]).map((row) => {
    const variant = row.variant as Row | null;
    const product = variant?.product as Row | null;
    return {
      id: row.id as string,
      type: row.movement_type as string,
      delta: row.quantity_delta as number,
      reason: (row.reason as string | null) ?? null,
      at: row.created_at as string,
      name: (product?.name_fr as string) ?? "",
      label: (variant?.label_fr as string) ?? "",
    };
  });

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-[1.75rem] font-semibold text-forest-900">
            Stocks
          </h1>
          <p className="mt-1 text-sm text-muted">
            {lieu ? (lieu === "QC" ? "Stock de Québec · " : "Stock de Montréal · ") : ""}
            {held.length} format{held.length > 1 ? "s" : ""} détenu{held.length > 1 ? "s" : ""}
            {allRows.length > held.length ? ` (${allRows.length - held.length} épuisé${allRows.length - held.length > 1 ? "s" : ""} masqué${allRows.length - held.length > 1 ? "s" : ""})` : ""}
            {low > 0 ? ` — ${low} sous le seuil d'alerte` : ""}
          </p>
        </div>

        <ListFilter placeholder="Produit, format, code…" label="Rechercher un format" />
      </div>

      <nav className="mt-4 flex flex-wrap gap-2 text-sm">
        <ScopeLink href="/admin/stocks" active={!lieu}>Tous</ScopeLink>
        <ScopeLink href="/admin/stocks?lieu=montreal" active={lieu === "MTL"}>Montréal</ScopeLink>
        <ScopeLink href="/admin/stocks?lieu=quebec" active={lieu === "QC"}>Québec</ScopeLink>
      </nav>

      <div className="mt-6 overflow-x-auto rounded-lg border border-line bg-surface">
        <table className="w-full min-w-[42rem] text-sm">
          <thead className="border-b border-line text-left text-xs tracking-wide text-muted uppercase">
            <tr>
              <th scope="col" className="px-4 py-3">Produit</th>
              <th scope="col" className="px-4 py-3 text-right">Départ</th>
              <th scope="col" className="px-4 py-3 text-right">Détenu</th>
              {lieu ? null : <th scope="col" className="px-4 py-3 text-right">Vendu</th>}
              <th scope="col" className="px-4 py-3 text-right">Réservé</th>
              <th scope="col" className="px-4 py-3 text-right">Disponible</th>
              {lieu ? null : <th scope="col" className="px-4 py-3 text-right">Dispo Montréal</th>}
              {lieu ? null : <th scope="col" className="px-4 py-3 text-right">Dispo Québec</th>}
              <th scope="col" className="px-4 py-3 text-right">Seuil</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {held.length === 0 ? (
              <tr>
                <td colSpan={lieu ? 6 : 9} className="px-4 py-8 text-center text-muted">
                  Aucun format ne correspond à cette recherche.
                </td>
              </tr>
            ) : null}
            {held.map((row) => {
              const isLow = row.available <= row.threshold;
              return (
                <tr key={row.sku} className={isLow ? "bg-mango-50" : undefined}>
                  <td className="px-4 py-3">
                    <span className="block font-semibold text-forest-900">{row.name}</span>
                    <span className="block text-xs text-muted">
                      {row.label} · {row.sku}
                    </span>
                  </td>
                  <td className="tabular px-4 py-3 text-right text-muted">{row.opening}</td>
                  <td className="tabular px-4 py-3 text-right">{row.onHand}</td>
                  {lieu ? null : <td className="tabular px-4 py-3 text-right">{row.sold}</td>}
                  <td className="tabular px-4 py-3 text-right text-muted">
                    {row.reserved}
                  </td>
                  <td
                    className={`tabular px-4 py-3 text-right font-semibold ${
                      isLow ? "text-warning" : "text-forest-900"
                    }`}
                  >
                    {isLow ? (
                      <span className="inline-flex items-center gap-1.5">
                        <AlertTriangle aria-hidden="true" className="size-4" />
                        {row.available}
                      </span>
                    ) : (
                      row.available
                    )}
                  </td>
                  {lieu ? null : <td className="tabular px-4 py-3 text-right">{row.montreal}</td>}
                  {lieu ? null : <td className="tabular px-4 py-3 text-right">{row.quebec}</td>}
                  <td className="px-4 py-3 text-right">
                    {canEdit ? (
                      <StockThresholdForm
                        variantId={row.variantId}
                        threshold={row.threshold}
                        name={`${row.name} ${row.label}`}
                      />
                    ) : (
                      <span className="tabular text-muted">{row.threshold}</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <section className="mt-10 max-w-3xl">
        <h2 className="font-display text-lg font-semibold text-forest-900">
          Enregistrer un mouvement
        </h2>
        <p className="mt-1 text-sm text-muted">
          Aucune quantité ne se corrige à la main : chaque variation passe par un
          mouvement daté, signé et motivé.
        </p>

        <div className="mt-4">
          {canEdit ? (
            <div>
            <StockMovementForm variants={rows} />
            <h3 className="mt-10 font-display text-base font-semibold text-forest-900">Transférer entre Montréal et Québec</h3>
            <p className="mt-1 text-sm text-muted">Le total ne change pas : le stock passe d&apos;un emplacement à l&apos;autre.</p>
            <div className="mt-4">
              <StockTransferForm variants={rows} />
            </div>
            </div>
          ) : (
            <p className="rounded-lg border border-line bg-surface p-5 text-sm text-muted">
              Seuls un gestionnaire ou un super administrateur peuvent modifier
              les stocks.
            </p>
          )}
        </div>
      </section>

      <section className="mt-10">
        <h2 className="font-display text-lg font-semibold text-forest-900">
          Registre des mouvements
        </h2>
        <p className="mt-1 text-sm text-muted">
          Les quarante derniers, saisies et ventes confondues.
        </p>

        {history.length === 0 ? (
          <p className="mt-4 rounded-lg border border-dashed border-line-strong bg-cream-50 p-5 text-sm text-muted">
            Aucun mouvement enregistré pour l&apos;instant.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto rounded-lg border border-line bg-surface">
            <table className="w-full min-w-[42rem] text-sm">
              <thead className="border-b border-line text-left text-xs tracking-wide text-muted uppercase">
                <tr>
                  <th scope="col" className="px-4 py-3">Date</th>
                  <th scope="col" className="px-4 py-3">Produit</th>
                  <th scope="col" className="px-4 py-3">Nature</th>
                  <th scope="col" className="px-4 py-3 text-right">Variation</th>
                  <th scope="col" className="px-4 py-3">Motif</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {history.map((entry) => (
                  <tr key={entry.id}>
                    <td className="px-4 py-3 whitespace-nowrap text-muted">
                      {new Date(entry.at).toLocaleDateString("fr-CA", {
                        day: "numeric",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </td>
                    <td className="px-4 py-3">
                      <span className="block text-forest-900">{entry.name}</span>
                      <span className="block text-xs text-muted">{entry.label}</span>
                    </td>
                    <td className="px-4 py-3">
                      {movementLabels[entry.type] ?? entry.type}
                    </td>
                    <td
                      className={`tabular px-4 py-3 text-right font-semibold ${
                        entry.delta > 0 ? "text-success" : "text-danger"
                      }`}
                    >
                      {entry.delta > 0 ? `+${entry.delta}` : entry.delta}
                    </td>
                    <td className="px-4 py-3 text-muted">{entry.reason ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function ScopeLink({
  href,
  active,
  children,
}: {
  href: string;
  active: boolean;
  children: React.ReactNode;
}) {
  return (
    <a
      href={href}
      aria-current={active ? "page" : undefined}
      className={
        active
          ? "inline-flex min-h-9 items-center rounded-md bg-forest-800 px-3 font-semibold text-cream-50"
          : "inline-flex min-h-9 items-center rounded-md border border-line bg-surface px-3 text-forest-900 hover:bg-cream-100"
      }
    >
      {children}
    </a>
  );
}
