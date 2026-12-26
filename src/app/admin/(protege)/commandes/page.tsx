import Link from "next/link";
import type { Metadata } from "next";
import { getOrders, TO_PREPARE_STATUSES } from "@/lib/admin/queries";
import { OrderStatusBadge, PaymentBadge } from "@/components/admin/order-badges";
import { ListFilter } from "@/components/admin/list-filter";
import { matches } from "@/lib/admin/search";
import { formatDate, formatPrice } from "@/lib/utils";

export const metadata: Metadata = { title: "Commandes" };
export const dynamic = "force-dynamic";

const METHOD_LABELS: Record<string, string> = {
  pickup: "Ramassage",
  local_delivery: "Livraison",
  shipping: "Expédition",
};

export default async function AdminOrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const status = typeof params.statut === "string" ? params.statut : undefined;
  const paymentStatus = typeof params.paiement === "string" ? params.paiement : undefined;

  // « À préparer » couvre deux statuts, exactement comme le compteur du
  // tableau de bord. Les autres valeurs restent des statuts exacts.
  const toPrepare = status === "a-preparer";
  // « En attente » : commandes qui attendent encore le paiement.
  const waiting = status === "en-attente";
  // Emplacement qui sert la commande : Québec ou Montréal.
  const lieu = params.lieu === "quebec" || params.lieu === "montreal" ? params.lieu : undefined;

  // Les tuiles « aujourd'hui » du tableau de bord mènent ici. La date est
  // recalculée côté serveur et non reçue du lien : un paramètre trafiqué ne
  // ferait qu'afficher d'autres commandes, mais autant que la page dise
  // vraiment ce qu'elle annonce.
  const reception = typeof params.reception === "string" ? params.reception : undefined;
  const todayMethod =
    reception === "ramassage"
      ? "pickup"
      : reception === "livraison"
        ? "local_delivery"
        : undefined;
  const today = new Date().toISOString().slice(0, 10);

  const query = typeof params.q === "string" ? params.q : "";

  const found = await getOrders({
    status: toPrepare ? TO_PREPARE_STATUSES : waiting ? "pending_payment" : status,
    paymentStatus,
    method: todayMethod,
    slotDate: todayMethod ? today : undefined,
  });

  // Le filtre s'applique APRÈS les filtres de statut, pas à leur place :
  // chercher un numéro dans « à encaisser » doit rester dans « à encaisser ».
  // Les commandes en attente de paiement restent en haut, quel que soit le
  // filtre. Le tri est stable : l'ordre par date est conservé dans chaque groupe.
  const orders = found
    .filter((order) => (lieu ? order.stockCode === (lieu === "quebec" ? "QC" : "MTL") : true))
    .filter((order) => matches(query, order.orderNumber, order.email, order.phone))
    .sort(
      (a, b) =>
        Number(a.status !== "pending_payment") - Number(b.status !== "pending_payment"),
    );

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-[1.75rem] font-semibold text-forest-900">
            Commandes
          </h1>
          <p className="mt-1 text-sm text-muted">
            {query ? `${orders.length} sur ${found.length}` : `${found.length}`} commande
            {found.length > 1 ? "s" : ""}
            {paymentStatus === "pending" ? " en attente de virement" : ""}
            {toPrepare ? " à préparer" : ""}
            {todayMethod === "pickup" ? " à ramasser aujourd'hui" : ""}
            {todayMethod === "local_delivery" ? " à livrer aujourd'hui" : ""}
          </p>
        </div>

        <ListFilter placeholder="Numéro, courriel, téléphone…" label="Rechercher une commande" />
      </div>

      <div className="mt-4">
        <nav className="flex flex-wrap gap-2 text-sm">
          <Filter href="/admin/commandes" active={!status && !paymentStatus}>
            Toutes
          </Filter>
          <Filter
            href="/admin/commandes?paiement=pending"
            active={paymentStatus === "pending"}
          >
            À encaisser
          </Filter>
          <Filter href="/admin/commandes?statut=a-preparer" active={toPrepare}>
            À préparer
          </Filter>
          <Filter href="/admin/commandes?statut=en-attente" active={waiting}>
            En attente
          </Filter>
          <Filter href="/admin/commandes?lieu=quebec" active={lieu === "quebec"}>
            Québec
          </Filter>
          <Filter href="/admin/commandes?lieu=montreal" active={lieu === "montreal"}>
            Montréal
          </Filter>
        </nav>
      </div>

      {orders.length === 0 ? (
        <p className="mt-8 rounded-lg border border-dashed border-line bg-surface p-8 text-center text-muted">
          Aucune commande ne correspond.
        </p>
      ) : (
        <div className="mt-6 overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full min-w-[62rem] text-sm">
            <thead className="border-b border-line text-left text-xs tracking-wide text-muted uppercase">
              <tr>
                <th scope="col" className="px-4 py-3">Commande</th>
                <th scope="col" className="px-4 py-3">Client</th>
                <th scope="col" className="px-4 py-3">Courriel</th>
                <th scope="col" className="px-4 py-3">Réception</th>
                <th scope="col" className="px-4 py-3">Ville</th>
                <th scope="col" className="px-4 py-3">Instructions particulières</th>
                <th scope="col" className="px-4 py-3">Vendu par</th>
                <th scope="col" className="px-4 py-3">Paiement</th>
                <th scope="col" className="px-4 py-3">Statut</th>
                <th scope="col" className="px-4 py-3 text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {orders.map((order) => (
                <tr key={order.id} className="hover:bg-cream-100">
                  <td className="px-4 py-3">
                    <Link
                      href={`/admin/commandes/${order.orderNumber}`}
                      className="font-semibold text-forest-900 underline-offset-2 hover:underline"
                    >
                      {order.orderNumber}
                    </Link>
                    <span className="block text-xs text-muted">
                      {formatDate(order.placedAt.slice(0, 10), "fr")}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-forest-900">
                    {order.customerName ?? <span className="text-muted">Non renseigné</span>}
                  </td>
                  <td className="px-4 py-3 text-forest-900 break-all">{order.email}</td>
                  <td className="px-4 py-3">
                    <span className="text-forest-900">
                      {METHOD_LABELS[order.method] ?? order.method}
                    </span>
                    {order.slot ? (
                      <span className="block text-xs text-muted">
                        {formatDate(order.slot.date, "fr")} · {order.slot.startTime}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 text-forest-900">
                    {order.city ?? <span className="text-muted">—</span>}
                  </td>
                  <td className="max-w-[16rem] px-4 py-3 text-forest-900">
                    {order.notes ? (
                      <span className="line-clamp-3 whitespace-pre-line" title={order.notes}>
                        {order.notes}
                      </span>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-forest-900">
                    {order.soldBy ?? <span className="text-muted">—</span>}
                  </td>
                  <td className="px-4 py-3">
                    <PaymentBadge status={order.paymentStatus} />
                  </td>
                  <td className="px-4 py-3">
                    <OrderStatusBadge status={order.status} />
                  </td>
                  <td className="tabular px-4 py-3 text-right font-semibold text-forest-900">
                    {formatPrice(order.totalCents, "fr")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Filter({
  href,
  active,
  children,
}: {
  href: string;
  active: boolean;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "true" : undefined}
      className={`inline-flex h-11 items-center rounded-md px-4 font-semibold transition-colors ${
        active
          ? "bg-forest-800 text-white"
          : "border border-line-strong text-forest-800 hover:bg-cream-100"
      }`}
    >
      {children}
    </Link>
  );
}
