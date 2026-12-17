import type { Metadata } from "next";
import Link from "next/link";
import { getLotCustomers, getSalesByLot, getSalesOverview } from "@/lib/admin/queries";
import { PrintButton } from "@/components/admin/print-button";
import { formatDate, formatPrice } from "@/lib/utils";

export const metadata: Metadata = { title: "Ventes" };
export const dynamic = "force-dynamic";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

const field =
  "h-11 rounded-sm border border-line-strong bg-surface px-3 text-sm text-forest-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest-700";

export default async function AdminSalesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const from = typeof params.du === "string" && DATE.test(params.du) ? params.du : "";
  const to = typeof params.au === "string" && DATE.test(params.au) ? params.au : "";
  const view = params.vue === "lot" ? "lot" : "produit";
  const period = { from: from || undefined, to: to || undefined };
  // Filtre en deux temps : le lot d'abord (code du lot, ou « __sans »), puis le produit.
  const selectedLot = typeof params.lot === "string" ? params.lot : "";
  const selectedProduct = typeof params.produit === "string" ? params.produit : "";

  // Une seule vue est chargée : la page reste courte et rapide.
  const selectedName = typeof params.prod === "string" ? params.prod : "";
  const allProductRows = view === "produit" ? await getSalesOverview(period) : [];
  const productNames = [...new Set(allProductRows.map((row) => row.name))].sort((a, b) => a.localeCompare(b, "fr"));
  const productRows = selectedName ? allProductRows.filter((row) => row.name === selectedName) : allProductRows;
  const allLotRows = view === "lot" ? await getSalesByLot(period) : [];
  const lotOf = (row: { lotCode: string | null }) => row.lotCode ?? "__sans";
  const lotOptions = [...new Map(allLotRows.map((row) => [lotOf(row), row.lotCode ?? "Sans lot"])).entries()];
  const productsInLot = selectedLot ? allLotRows.filter((row) => lotOf(row) === selectedLot) : [];
  let lotRows = selectedLot ? allLotRows.filter((row) => lotOf(row) === selectedLot) : allLotRows;
  if (selectedLot && selectedProduct) lotRows = lotRows.filter((row) => row.key === selectedProduct);
  // Liste des clients : seulement quand un lot ET un produit précis sont choisis.
  const lotCustomers =
    view === "lot" && selectedLot && selectedProduct && lotRows.length === 1
      ? await getLotCustomers(lotRows[0].lotId, lotRows[0].variantId)
      : null;

  const totalCents = view === "produit"
    ? productRows.reduce((sum, row) => sum + row.amountCents, 0)
    : lotRows.reduce((sum, row) => sum + row.amountCents, 0);
  const totalQuantity = view === "produit"
    ? productRows.reduce((sum, row) => sum + row.quantity, 0)
    : lotRows.reduce((sum, row) => sum + row.sold, 0);

  const linkFor = (nextView: "produit" | "lot") => {
    const query = new URLSearchParams();
    if (from) query.set("du", from);
    if (to) query.set("au", to);
    if (nextView === "lot") query.set("vue", "lot");
    if (nextView === "produit" && selectedName) query.set("prod", selectedName);
    if (nextView === "lot" && selectedLot) query.set("lot", selectedLot);
    if (nextView === "lot" && selectedLot && selectedProduct) query.set("produit", selectedProduct);
    const qs = query.toString();
    return qs ? `/admin/ventes?${qs}` : "/admin/ventes";
  };

  const tab = (value: "produit" | "lot", label: string) => (
    <Link
      href={linkFor(value)}
      aria-current={view === value ? "page" : undefined}
      className={`inline-flex h-11 items-center rounded-md px-4 text-sm font-semibold transition-colors ${
        view === value ? "bg-forest-800 text-white" : "text-forest-800 hover:bg-cream-100"
      }`}
    >
      {label}
    </Link>
  );

  return (
    <div>
      <h1 className="font-display text-[1.75rem] font-semibold text-forest-900">Ventes</h1>
      <p className="mt-1 text-sm text-muted">
        Commandes payées et non annulées uniquement.
      </p>

      <div className="mt-6 flex flex-wrap items-end justify-between gap-4 print:hidden">
        <nav aria-label="Vue" className="inline-flex gap-1 rounded-lg border border-line bg-surface p-1">
          {tab("produit", "Par produit")}
          {tab("lot", "Par lot")}
        </nav>

        <form className="flex flex-wrap items-end gap-3" action="/admin/ventes">
          {view === "lot" ? <input type="hidden" name="vue" value="lot" /> : null}
          {view === "produit" ? (
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-semibold text-forest-900">Produit</span>
              <select name="prod" defaultValue={selectedName} className={`${field} min-w-[14rem]`}>
                <option value="">Tous les produits</option>
                {productNames.map((name) => (
                  <option key={name} value={name}>{name}</option>
                ))}
              </select>
            </label>
          ) : null}
          {view === "lot" ? (
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-semibold text-forest-900">1. Lot</span>
              <select name="lot" defaultValue={selectedLot} className={`${field} min-w-[12rem]`}>
                <option value="">Choisir un lot</option>
                {lotOptions.map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
          ) : null}
          {view === "lot" && selectedLot ? (
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-semibold text-forest-900">2. Produit</span>
              <select name="produit" defaultValue={selectedProduct} className={`${field} min-w-[16rem]`}>
                <option value="">Tous les produits du lot</option>
                {productsInLot.map((row) => (
                  <option key={row.key} value={row.key}>
                    {`${row.name}${row.label ? ` ${row.label}` : ""}`}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-semibold text-forest-900">Du</span>
            <input type="date" name="du" defaultValue={from} className={field} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-semibold text-forest-900">Au</span>
            <input type="date" name="au" defaultValue={to} className={field} />
          </label>
          <button type="submit" className="h-11 rounded-md bg-forest-800 px-4 text-sm font-semibold text-white hover:bg-forest-900">
            Appliquer
          </button>
          {from || to || selectedLot || selectedName ? (
            <Link href={linkFor(view)} className="inline-flex h-11 items-center text-sm font-semibold text-forest-800 hover:underline">
              Toutes les dates
            </Link>
          ) : null}
        </form>
      </div>

      <div className="mt-6 grid gap-4 sm:grid-cols-2 print:hidden">
        <div className="rounded-lg border border-line bg-surface p-4">
          <p className="text-xs tracking-wide text-muted uppercase">Encaissé</p>
          <p className="tabular mt-1 text-2xl font-semibold text-forest-900">{formatPrice(totalCents, "fr")}</p>
        </div>
        <div className="rounded-lg border border-line bg-surface p-4">
          <p className="text-xs tracking-wide text-muted uppercase">Produits vendus</p>
          <p className="tabular mt-1 text-2xl font-semibold text-forest-900">{totalQuantity}</p>
        </div>
      </div>

      {view === "produit" ? (
        productRows.length === 0 ? (
          <p className="mt-8 rounded-lg border border-dashed border-line bg-surface p-8 text-center text-muted">
            Aucun produit à afficher.
          </p>
        ) : (
          <div className="mt-6 overflow-x-auto rounded-lg border border-line bg-surface">
            <table className="w-full min-w-[40rem] text-sm">
              <thead className="border-b border-line text-left text-xs tracking-wide text-muted uppercase">
                <tr>
                  <th scope="col" className="px-4 py-3">Produit</th>
                  <th scope="col" className="px-4 py-3">Format</th>
                  <th scope="col" className="px-4 py-3 text-right">Vendu</th>
                  <th scope="col" className="px-4 py-3 text-right">Encaissé</th>
                  <th scope="col" className="px-4 py-3 text-right">Restant</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {productRows.map((row) => {
                  const none = row.quantity === 0;
                  return (
                    <tr key={row.sku} className={none ? "text-danger" : ""}>
                      <td className={`px-4 py-3 font-semibold ${none ? "" : "text-forest-900"}`}>
                        {row.name}
                        {row.published ? null : <span className="ml-2 text-xs font-normal text-muted">(brouillon)</span>}
                      </td>
                      <td className="px-4 py-3">{row.label || "—"}</td>
                      <td className="tabular px-4 py-3 text-right">{row.quantity}</td>
                      <td className="tabular px-4 py-3 text-right font-semibold">{formatPrice(row.amountCents, "fr")}</td>
                      <td className="tabular px-4 py-3 text-right">{row.remaining}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : lotRows.length === 0 ? (
        <p className="mt-8 rounded-lg border border-dashed border-line bg-surface p-8 text-center text-muted">
          Aucun lot à afficher.
        </p>
      ) : (
        <div className="mt-6 overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full min-w-[48rem] text-sm">
            <thead className="border-b border-line text-left text-xs tracking-wide text-muted uppercase">
              <tr>
                <th scope="col" className="px-4 py-3">Lot</th>
                <th scope="col" className="px-4 py-3">Péremption</th>
                <th scope="col" className="px-4 py-3">Produit</th>
                <th scope="col" className="px-4 py-3">Format</th>
                <th scope="col" className="px-4 py-3 text-right">Reçu</th>
                <th scope="col" className="px-4 py-3 text-right">Vendu</th>
                <th scope="col" className="px-4 py-3 text-right">Restant</th>
                <th scope="col" className="px-4 py-3 text-right">Encaissé</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {lotRows.map((row) => (
                <tr key={row.key}>
                  <td className="px-4 py-3 font-semibold text-forest-900">{row.lotCode ?? "Sans lot"}</td>
                  <td className="px-4 py-3">{row.expiresAt ? formatDate(row.expiresAt, "fr") : "—"}</td>
                  <td className="px-4 py-3 text-forest-900">{row.name}</td>
                  <td className="px-4 py-3">{row.label || "—"}</td>
                  <td className="tabular px-4 py-3 text-right">{row.received}</td>
                  <td className="tabular px-4 py-3 text-right">{row.sold}</td>
                  <td className="tabular px-4 py-3 text-right">{row.remaining}</td>
                  <td className="tabular px-4 py-3 text-right font-semibold">{formatPrice(row.amountCents, "fr")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {lotCustomers ? (
        <section className="mt-10" aria-labelledby="clients-lot">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 id="clients-lot" className="font-display text-xl font-semibold text-forest-900">
                Clients : lot {lotRows[0].lotCode ?? "sans lot"} · {lotRows[0].name}
                {lotRows[0].label ? ` ${lotRows[0].label}` : ""}
              </h2>
              <p className="mt-1 text-sm text-muted">
                {lotCustomers.length} commande{lotCustomers.length > 1 ? "s" : ""} payée{lotCustomers.length > 1 ? "s" : ""},
                toutes périodes confondues. Les commandes non livrées ne figurent pas encore ici.
              </p>
            </div>
            <PrintButton />
          </div>
          {lotCustomers.length === 0 ? (
            <p className="mt-6 rounded-lg border border-dashed border-line bg-surface p-8 text-center text-muted">
              Aucun client pour ce lot et ce produit.
            </p>
          ) : (
            <div className="mt-4 overflow-x-auto rounded-lg border border-line bg-surface">
              <table className="w-full min-w-[44rem] text-sm">
                <thead className="border-b border-line text-left text-xs tracking-wide text-muted uppercase">
                  <tr>
                    <th scope="col" className="px-4 py-3">Commande</th>
                    <th scope="col" className="px-4 py-3">Date</th>
                    <th scope="col" className="px-4 py-3">Client</th>
                    <th scope="col" className="px-4 py-3">Courriel</th>
                    <th scope="col" className="px-4 py-3">Téléphone</th>
                    <th scope="col" className="px-4 py-3 text-right">Quantité</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {lotCustomers.map((customer) => (
                    <tr key={customer.orderId}>
                      <td className="px-4 py-3 font-semibold text-forest-900">{customer.orderNumber}</td>
                      <td className="px-4 py-3">{formatDate(customer.placedAt.slice(0, 10), "fr")}</td>
                      <td className="px-4 py-3 text-forest-900">{customer.customerName ?? <span className="text-muted">Non renseigné</span>}</td>
                      <td className="px-4 py-3">{customer.email ?? "—"}</td>
                      <td className="px-4 py-3">{customer.phone ?? "—"}</td>
                      <td className="tabular px-4 py-3 text-right">{customer.quantity}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
