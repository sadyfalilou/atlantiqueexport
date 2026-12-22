"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { Button } from "@/components/ui/button";
import { updateAnnouncementAction, type SettingsState } from "@/app/actions/admin";

const field =
  "w-full rounded-sm border border-line-strong bg-surface px-3 py-2 text-sm text-forest-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest-700";

function Submit() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="sm" disabled={pending}>
      {pending ? "Enregistrement…" : "Enregistrer le texte"}
    </Button>
  );
}

/** Texte de la barre d'annonce, en haut de chaque page du site. */
export function AnnouncementForm({ text }: { text: string }) {
  const [state, formAction] = useActionState<SettingsState, FormData>(updateAnnouncementAction, {
    status: "idle",
  });

  return (
    <form action={formAction} className="mt-4 space-y-3 text-sm">
      <label className="block">
        <span className="mb-1 block text-muted">Texte de la barre d&apos;annonce (français, 160 caractères au maximum)</span>
        <input name="text" defaultValue={text} required maxLength={160} className={field} />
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
