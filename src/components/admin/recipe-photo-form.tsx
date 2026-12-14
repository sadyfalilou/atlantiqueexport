"use client";

import Image from "next/image";
import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { Button } from "@/components/ui/button";
import {
  removeRecipeImageAction,
  uploadRecipeImageAction,
  type PhotoState,
} from "@/app/actions/admin";

function Submit() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="secondary" disabled={pending}>
      {pending ? "Envoi en cours…" : "Remplacer la photo"}
    </Button>
  );
}

function RemoveButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="ghost" disabled={pending}>
      Retirer la photo
    </Button>
  );
}

/**
 * Photo d'une recette : une seule, affichée sur la carte et sur la page.
 * Le serveur revérifie le rôle ; ce formulaire ne fait qu'envoyer le fichier.
 */
export function RecipePhotoForm({
  recipeId,
  slug,
  imageUrl,
  titleFr,
  canEdit,
}: {
  recipeId: string;
  slug: string;
  imageUrl: string | null;
  titleFr: string;
  canEdit: boolean;
}) {
  const [state, formAction] = useActionState<PhotoState, FormData>(
    uploadRecipeImageAction,
    { status: "idle" },
  );

  return (
    <section className="rounded-lg border border-line bg-surface p-5">
      <h2 className="font-display text-lg font-semibold text-forest-900">Photo</h2>

      <div className="mt-4 flex flex-col gap-5 sm:flex-row sm:items-start">
        <div className="relative aspect-[16/10] w-full overflow-hidden rounded-md bg-cream-100 sm:w-72">
          {imageUrl ? (
            <Image src={imageUrl} alt={titleFr} fill sizes="288px" className="object-cover" />
          ) : (
            <span className="flex h-full items-center justify-center text-sm text-muted">
              Aucune photo
            </span>
          )}
        </div>

        {canEdit ? (
          <div className="flex flex-col gap-4">
            <form action={formAction} className="flex flex-col gap-3">
              <input type="hidden" name="recipeId" value={recipeId} />
              <input type="hidden" name="slug" value={slug} />
              <label className="flex flex-col gap-1.5 text-sm">
                <span className="font-semibold text-forest-900">Choisir une image</span>
                <input
                  name="photo"
                  type="file"
                  required
                  accept="image/jpeg,image/png,image/webp,image/avif"
                  className="text-sm text-forest-900 file:mr-3 file:h-11 file:rounded-md file:border-0 file:bg-cream-100 file:px-4 file:text-sm file:font-semibold file:text-forest-800"
                />
              </label>
              <p className="text-xs text-muted">JPEG, PNG, WebP ou AVIF, 5 Mo au maximum.</p>
              <div className="flex flex-wrap items-center gap-3">
                <Submit />
                {state.status === "saved" && state.message ? (
                  <span role="status" className="text-sm text-success">{state.message}</span>
                ) : null}
                {state.status === "error" && state.message ? (
                  <span role="alert" className="text-sm text-danger">{state.message}</span>
                ) : null}
              </div>
            </form>

            {imageUrl ? (
              <form action={removeRecipeImageAction}>
                <input type="hidden" name="recipeId" value={recipeId} />
                <input type="hidden" name="slug" value={slug} />
                <RemoveButton />
              </form>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
