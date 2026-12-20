"use client";

import { useActionState, useRef } from "react";
import { useFormStatus } from "react-dom";
import { transferStockAction, type StockState } from "@/app/actions/admin";
import { Button } from "@/components/ui/button";

const field =
  "h-11 w-full rounded-sm border border-line-strong bg-surface px-3 text-sm text-forest-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest-700";
const labelClass = "text-sm font-semibold text-forest-900";

function Submit() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="secondary" disabled={pending}>
      {pending ? "Transfert en cours…" : "Transférer"}
    </Button>
  );
}

/** Déplacement de stock entre Montréal et Québec. Le total ne change pas. */
export function StockTransferForm({
  variants,
}: {
  variants: Array<{ variantId: string; sku: string; label: string; name: string }>;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [state, action] = useActionState<StockState, FormData>(
    async (previous, formData) => {
      const result = await transferStockAction(previous, formData);
      if (result.status === "saved") formRef.current?.reset();
      return result;
    },
    { status: "idle" },
  );

  return (
    <form ref={formRef} action={action} className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-5">
      <div className="flex flex-col gap-1.5">
        <label className={labelClass} htmlFor="transferVariant">Format</label>
        <select id="transferVariant" name="variantId" required defaultValue="" className={field}>
          <option value="" disabled>— Choisissez un format —</option>
          {variants.map((v) => (
            <option key={v.variantId} value={v.variantId}>
              {v.name} — {v.label} ({v.sku})
            </option>
          ))}
        </select>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="flex flex-col gap-1.5">
          <label className={labelClass} htmlFor="transferFrom">De</label>
          <select id="transferFrom" name="from" defaultValue="MTL" className={field}>
            <option value="MTL">Montréal</option>
            <option value="QC">Québec</option>
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label className={labelClass} htmlFor="transferTo">Vers</label>
          <select id="transferTo" name="to" defaultValue="QC" className={field}>
            <option value="MTL">Montréal</option>
            <option value="QC">Québec</option>
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label className={labelClass} htmlFor="transferQuantity">Quantité</label>
          <input id="transferQuantity" name="quantity" type="number" min={1} required className={field} />
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <label className={labelClass} htmlFor="transferReason">Motif (facultatif)</label>
        <input id="transferReason" name="reason" maxLength={200} className={field} />
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <Submit />
        {state.status === "saved" ? (
          <span role="status" className="text-sm text-success">Transfert enregistré.</span>
        ) : null}
        {state.status === "error" && state.message ? (
          <span role="alert" className="text-sm text-danger">{state.message}</span>
        ) : null}
      </div>
    </form>
  );
}
