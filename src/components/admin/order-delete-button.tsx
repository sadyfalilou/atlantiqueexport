"use client";

import { useState } from "react";
import { deleteOrderAction } from "@/app/actions/admin";

/**
 * Suppression d'une commande annulée, en deux temps. Le libellé précise ce qui
 * disparaît : la commande, ses articles, son historique et ses paiements.
 */
export function DeleteOrderButton({ orderId }: { orderId: string }) {
  const [confirming, setConfirming] = useState(false);

  if (!confirming) {
    return (
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="h-11 w-full rounded-md border-2 border-danger px-4 text-sm font-semibold text-danger hover:bg-cream-100"
      >
        Supprimer la commande
      </button>
    );
  }

  return (
    <form action={deleteOrderAction} className="space-y-3">
      <input type="hidden" name="orderId" value={orderId} />
      <p className="text-sm text-forest-900">
        Supprimer définitivement cette commande ? Ses articles, son historique et
        ses paiements disparaissent. C&apos;est irréversible.
      </p>
      <div className="flex gap-2">
        <button
          type="submit"
          className="h-11 flex-1 rounded-md bg-danger px-4 text-sm font-semibold text-white hover:brightness-90"
        >
          Confirmer la suppression
        </button>
        <button
          type="button"
          onClick={() => setConfirming(false)}
          className="h-11 flex-1 rounded-md px-4 text-sm font-semibold text-forest-800 hover:bg-cream-100"
        >
          Annuler
        </button>
      </div>
    </form>
  );
}
