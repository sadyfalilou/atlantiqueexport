"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { Button } from "@/components/ui/button";
import {
  updateOrderCustomerAction,
  type CustomerState,
} from "@/app/actions/admin";

const field =
  "w-full rounded-sm border border-line-strong bg-surface px-3 py-2 text-sm text-forest-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest-700";

function Submit() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="sm" disabled={pending}>
      {pending ? "Enregistrement…" : "Enregistrer le client"}
    </Button>
  );
}

/**
 * Nom, courriel et instructions d'une commande, modifiables par l'équipe.
 * Le serveur revérifie le rôle et la validité : ce formulaire n'est qu'un guichet.
 */
export function OrderCustomerForm({
  orderId,
  customerName,
  email,
  notes,
  soldBy,
}: {
  orderId: string;
  customerName: string | null;
  email: string;
  notes: string | null;
  soldBy: string | null;
}) {
  const [state, formAction] = useActionState<CustomerState, FormData>(
    updateOrderCustomerAction,
    { status: "idle" },
  );

  return (
    <form action={formAction} className="mt-4 space-y-3 text-sm">
      <input type="hidden" name="orderId" value={orderId} />

      <label className="block">
        <span className="mb-1 block text-muted">Nom complet</span>
        <input name="customerName" defaultValue={customerName ?? ""} required minLength={2} maxLength={120} className={field} />
      </label>

      <label className="block">
        <span className="mb-1 block text-muted">Courriel</span>
        <input name="email" type="email" defaultValue={email} required maxLength={254} className={field} />
      </label>

      <label className="block">
        <span className="mb-1 block text-muted">Vendu par</span>
        <input name="soldBy" defaultValue={soldBy ?? ""} maxLength={120} className={field} />
      </label>

      <label className="block">
        <span className="mb-1 block text-muted">Instructions particulières</span>
        <textarea name="notes" defaultValue={notes ?? ""} rows={3} maxLength={1000} className={field} />
      </label>

      <div className="flex flex-wrap items-center gap-3">
        <Submit />
        {state.status === "saved" && state.message ? (
          <span className="text-sm text-forest-800">{state.message}</span>
        ) : null}
        {state.status === "error" && state.message ? (
          <span role="alert" className="text-sm text-danger">{state.message}</span>
        ) : null}
      </div>
    </form>
  );
}
