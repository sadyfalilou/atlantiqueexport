"use client";

import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { submitPreorderAction, type PreorderState } from "@/app/actions/preorders";
import type { Locale } from "@/lib/types";

const field =
  "w-full rounded-sm border border-line-strong bg-surface px-3 py-2 text-sm text-forest-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest-700";

function Submit({ label, pendingLabel }: { label: string; pendingLabel: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="primary" disabled={pending}>
      {pending ? pendingLabel : label}
    </Button>
  );
}

/**
 * Formulaire de précommande, sur la fiche d'un produit en arrivage. Aucun prix
 * ni paiement : il recueille les coordonnées et la quantité souhaitée.
 */
export function PreorderForm({
  productId,
  variantId,
  locale,
}: {
  productId: string;
  variantId: string;
  locale: Locale;
}) {
  const t = useTranslations("preorder");
  // Moment d'affichage du formulaire, pour écarter les envois trop rapides (robots).
  const [startedAt] = useState(() => Date.now());
  const [state, formAction] = useActionState<PreorderState, FormData>(
    submitPreorderAction,
    { status: "idle" },
  );

  if (state.status === "saved") {
    return (
      <p role="status" className="rounded-lg border border-success/40 bg-cream-50 p-4 text-sm text-forest-900">
        {t("saved")}
      </p>
    );
  }

  return (
    <section className="rounded-lg border border-line bg-cream-50 p-5">
      <h3 className="font-display text-lg font-semibold text-forest-900">{t("title")}</h3>
      <p className="mt-1 text-sm text-muted">{t("intro")}</p>

      <form action={formAction} className="mt-4 grid gap-3 sm:grid-cols-2">
        <input type="hidden" name="productId" value={productId} />
        <input type="hidden" name="variantId" value={variantId} />
        <input type="hidden" name="locale" value={locale} />
        <input type="hidden" name="startedAt" value={startedAt} />
        {/* Champ piège : invisible pour les personnes, rempli par les robots. */}
        <div aria-hidden="true" className="hidden">
          <label>
            Site web
            <input name="website" tabIndex={-1} autoComplete="off" />
          </label>
        </div>

        <label className="flex flex-col gap-1 text-sm sm:col-span-2">
          <span className="font-semibold text-forest-900">{t("name")}</span>
          <input name="customerName" required minLength={2} maxLength={120} autoComplete="name" className={field} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-semibold text-forest-900">{t("phone")}</span>
          <input name="phone" type="tel" required minLength={7} maxLength={30} autoComplete="tel" className={field} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-semibold text-forest-900">{t("email")}</span>
          <input name="email" type="email" maxLength={254} autoComplete="email" className={field} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-semibold text-forest-900">{t("quantity")}</span>
          <input name="quantity" type="number" min={1} max={10} defaultValue={1} required className={field} />
        </label>
        <label className="flex flex-col gap-1 text-sm sm:col-span-2">
          <span className="font-semibold text-forest-900">{t("note")}</span>
          <textarea name="note" rows={2} maxLength={500} className={field} />
        </label>

        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <Submit label={t("submit")} pendingLabel={t("sending")} />
          {state.status === "error" && state.code ? (
            <span role="alert" className="text-sm text-danger">{t(state.code === "name" ? "nameInvalid" : state.code)}</span>
          ) : null}
        </div>
      </form>
    </section>
  );
}
