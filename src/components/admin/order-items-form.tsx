"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { Button } from "@/components/ui/button";
import { updateOrderItemsAction, type OrderItemsState } from "@/app/actions/admin";
import type { EditableVariant } from "@/lib/admin/queries";
import { formatPrice } from "@/lib/utils";

const field =
  "h-11 rounded-sm border border-line-strong bg-surface px-3 text-sm text-forest-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest-700";

export interface EditableLine {
  variantId: string | null;
  name: string;
  label: string;
  sku: string;
  quantity: number;
}

/** Choix de format : les formats actifs, plus celui de l'article s'il n'est plus actif. */
function formatOptions(variants: EditableVariant[], lines: EditableLine[]) {
  const options = variants.map((variant) => ({
    id: variant.id,
    text: `${variant.name} ${variant.label} · ${formatPrice(variant.unitPriceCents, "fr")}`,
  }));
  for (const line of lines) {
    if (line.variantId && !options.some((option) => option.id === line.variantId)) {
      options.unshift({ id: line.variantId, text: `${line.name} ${line.label} (plus en vente)` });
    }
  }
  return options;
}

function Submit() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="secondary" disabled={pending}>
      {pending ? "Enregistrement…" : "Enregistrer les articles"}
    </Button>
  );
}

/**
 * Modification des articles d'une commande en cours. Mettre 0 retire un
 * article. Le stock réservé suit, et l'écart avec le montant encaissé est
 * indiqué après l'enregistrement.
 */
export function OrderItemsForm({
  orderId,
  lines,
  variants,
}: {
  orderId: string;
  lines: EditableLine[];
  variants: EditableVariant[];
}) {
  const [state, formAction] = useActionState<OrderItemsState, FormData>(
    updateOrderItemsAction,
    { status: "idle" },
  );

  return (
    <form action={formAction} className="space-y-5 p-5">
      <input type="hidden" name="orderId" value={orderId} />

      <div className="overflow-x-auto">
        <table className="w-full min-w-[32rem] text-sm">
          <thead className="text-left text-xs tracking-wide text-muted uppercase">
            <tr>
              <th scope="col" className="py-2">Produit</th>
              <th scope="col" className="py-2 text-right">Quantité</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {lines.filter((line) => line.variantId).map((line) => (
              <tr key={line.variantId ?? line.sku} className="align-top">
                <td className="py-3">
                  <span className="block font-semibold text-forest-900">{line.name}</span>
                  <span className="block text-xs text-muted">{line.label} · {line.sku}</span>
                  <select
                    name={`variant_${line.variantId}`}
                    defaultValue={line.variantId ?? ""}
                    aria-label={`Format de ${line.name}`}
                    className={`${field} mt-2 w-full max-w-xs`}
                  >
                    {formatOptions(variants, lines).map((option) => (
                      <option key={option.id} value={option.id}>{option.text}</option>
                    ))}
                  </select>
                </td>
                <td className="py-3 text-right">
                  <input
                    name={`qty_${line.variantId}`}
                    type="number"
                    min={0}
                    max={999}
                    defaultValue={line.quantity}
                    aria-label={`Quantité de ${line.name} ${line.label}`}
                    className={`${field} w-24 text-right`}
                  />
                  <label className="mt-2 flex items-center justify-end gap-2 text-xs text-danger">
                    <input name={`remove_${line.variantId}`} type="checkbox" className="size-4" />
                    Supprimer cet article
                  </label>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <fieldset className="rounded-lg border border-line p-4">
        <legend className="px-1 text-sm font-semibold text-forest-900">Ajouter un format</legend>
        <div className="mt-2 flex flex-wrap items-end gap-3">
          <label className="flex min-w-[16rem] flex-1 flex-col gap-1 text-sm">
            <span className="text-muted">Format</span>
            <select name="addVariant" defaultValue="" className={field}>
              <option value="">Choisir un format</option>
              {variants.map((variant) => (
                <option key={variant.id} value={variant.id}>
                  {`${variant.name} ${variant.label} · ${formatPrice(variant.unitPriceCents, "fr")}`}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted">Quantité</span>
            <input name="addQuantity" type="number" min={1} max={999} defaultValue={1} className={`${field} w-24`} />
          </label>
        </div>
      </fieldset>

      <div className="flex flex-wrap items-center gap-4">
        <Submit />
        <p className="text-xs text-muted">
          Changer le format déplace la quantité sur le nouveau format. Le montant déjà
          encaissé ne change pas.
        </p>
      </div>

      {state.status === "saved" && state.message ? (
        <p role="status" className="rounded-md border border-success/40 bg-cream-50 p-3 text-sm text-forest-900">
          {state.message}
        </p>
      ) : null}
      {state.status === "error" && state.message ? (
        <p role="alert" className="rounded-md border border-danger/40 bg-cream-50 p-3 text-sm text-danger">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
