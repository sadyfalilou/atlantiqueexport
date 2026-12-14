import type { Metadata } from "next";
import Link from "next/link";
import { getPreorders } from "@/lib/admin/queries";
import { updatePreorderStatusAction } from "@/app/actions/admin";
import { DeletePreorderButton } from "@/components/admin/preorder-delete-button";
import { formatDate } from "@/lib/utils";

export const metadata: Metadata = { title: "Précommandes" };
export const dynamic = "force-dynamic";

const STATUS_LABELS: Record<string, string> = {
  new: "Nouvelle",
  contacted: "Contactée",
  closed: "Close",
};

export default async function AdminPreordersPage() {
  const requests = await getPreorders();
  const open = requests.filter((r) => r.status === "new").length;

  return (
    <div>
      <h1 className="font-display text-[1.75rem] font-semibold text-forest-900">Précommandes</h1>
      <p className="mt-1 text-sm text-muted">
        {requests.length} demande{requests.length > 1 ? "s" : ""} · {open} nouvelle
        {open > 1 ? "s" : ""}
      </p>

      {requests.length === 0 ? (
        <p className="mt-8 rounded-lg border border-dashed border-line bg-surface p-8 text-center text-muted">
          Aucune demande de précommande pour l&apos;instant.
        </p>
      ) : (
        <div className="mt-6 overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full min-w-[60rem] text-sm">
            <thead className="border-b border-line text-left text-xs tracking-wide text-muted uppercase">
              <tr>
                <th scope="col" className="px-4 py-3">Reçue le</th>
                <th scope="col" className="px-4 py-3">Produit</th>
                <th scope="col" className="px-4 py-3">Client</th>
                <th scope="col" className="px-4 py-3 text-right">Qté</th>
                <th scope="col" className="px-4 py-3">Note</th>
                <th scope="col" className="px-4 py-3">Statut</th>
                <th scope="col" className="px-4 py-3"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {requests.map((request) => (
                <tr key={request.id} className="align-top">
                  <td className="px-4 py-3 text-muted">{formatDate(request.createdAt, "fr")}</td>
                  <td className="px-4 py-3">
                    <Link
                      href={`/admin/produits/${request.productSlug}`}
                      className="font-semibold text-forest-900 underline-offset-2 hover:underline"
                    >
                      {request.productName}
                    </Link>
                    <span className="block text-xs text-muted">{request.variantLabel}</span>
                  </td>
                  <td className="px-4 py-3">
                    <span className="block font-semibold text-forest-900">{request.customerName}</span>
                    {request.email ? (
                      <a href={`mailto:${request.email}`} className="block text-forest-800 hover:underline">
                        {request.email}
                      </a>
                    ) : null}
                    {request.phone ? <span className="block text-muted">{request.phone}</span> : null}
                  </td>
                  <td className="tabular px-4 py-3 text-right font-semibold text-forest-900">{request.quantity}</td>
                  <td className="max-w-[16rem] px-4 py-3 text-forest-900">
                    {request.note ?? <span className="text-muted">—</span>}
                  </td>
                  <td className="px-4 py-3">
                    <form action={updatePreorderStatusAction} className="flex items-center gap-2">
                      <input type="hidden" name="requestId" value={request.id} />
                      <select name="status" defaultValue={request.status} className="h-9 rounded-sm border border-line-strong bg-surface px-2 text-sm">
                        {Object.entries(STATUS_LABELS).map(([value, label]) => (
                          <option key={value} value={value}>{label}</option>
                        ))}
                      </select>
                      <button type="submit" className="h-9 rounded-md px-3 text-sm font-semibold text-forest-800 hover:bg-cream-100">
                        Enregistrer
                      </button>
                    </form>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <DeletePreorderButton requestId={request.id} />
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
