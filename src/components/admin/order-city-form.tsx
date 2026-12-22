"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { Button } from "@/components/ui/button";
import { updateOrderCityAction, type CityState } from "@/app/actions/admin";
import { stockCodeForCity } from "@/lib/admin/order-city";

const field =
  "w-full rounded-sm border border-line-strong bg-surface px-3 py-2 text-sm text-forest-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest-700";

function Submit() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="sm" disabled={pending}>
      {pending ? "Enregistrement…" : "Enregistrer la ville"}
    </Button>
  );
}

/**
 * Ville d'une commande. Changer la ville change aussi le stock qui sert la
 * commande : Québec prend au stock de Québec, toute autre ville au stock de
 * Montréal. Le serveur revérifie le rôle, l'état de la commande et le stock.
 */
export function OrderCityForm({
  orderId,
  city,
}: {
  orderId: string;
  city: string | null;
}) {
  const [state, formAction] = useActionState<CityState, FormData>(
    updateOrderCityAction,
    {
      status: "idle",
    },
  );
  const current = city ?? "";
  const stock =
    current && stockCodeForCity(current) === "QC" ? "Québec" : "Montréal";

  return (
    <form action={formAction} className="mt-4 space-y-3 text-sm">
      <input type="hidden" name="orderId" value={orderId} />

      <label className="block">
        <span className="mb-1 block text-muted">Ville</span>
        <input
          name="city"
          defaultValue={current}
          required
          minLength={2}
          maxLength={80}
          className={field}
        />
      </label>

      <p className="text-xs text-muted">
        Stock utilisé : {stock}. Québec prend au stock de Québec ; toute autre
        ville au stock de Montréal.
      </p>

      <div className="flex flex-wrap items-center gap-3">
        <Submit />
        {state.status === "saved" && state.message ? (
          <span className="text-sm text-forest-800">{state.message}</span>
        ) : null}
        {state.status === "error" && state.message ? (
          <span role="alert" className="text-sm text-danger">
            {state.message}
          </span>
        ) : null}
      </div>
    </form>
  );
}
