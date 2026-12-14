"use client";

import { useState } from "react";
import { deletePreorderAction } from "@/app/actions/admin";

/**
 * Suppression d'une précommande en deux temps : un premier clic demande
 * confirmation, le second supprime. Rien n'est effacé par erreur.
 */
export function DeletePreorderButton({ requestId }: { requestId: string }) {
  const [confirming, setConfirming] = useState(false);

  if (!confirming) {
    return (
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="h-9 rounded-md px-3 text-sm font-semibold text-danger hover:bg-cream-100"
      >
        Supprimer
      </button>
    );
  }

  return (
    <form action={deletePreorderAction} className="flex flex-col items-end gap-2">
      <input type="hidden" name="requestId" value={requestId} />
      <span className="text-xs text-muted">Supprimer définitivement ?</span>
      <div className="flex items-center gap-2">
        <button
          type="submit"
          className="h-9 rounded-md bg-danger px-3 text-sm font-semibold text-white hover:brightness-90"
        >
          Confirmer
        </button>
        <button
          type="button"
          onClick={() => setConfirming(false)}
          className="h-9 rounded-md px-3 text-sm font-semibold text-forest-800 hover:bg-cream-100"
        >
          Annuler
        </button>
      </div>
    </form>
  );
}
