"use client";

/** Lance l'impression de la page. Les parties de l'écran à ne pas imprimer portent `print:hidden`. */
export function PrintButton() {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="print:hidden inline-flex h-11 items-center rounded-md border-2 border-forest-800 px-4 text-sm font-semibold text-forest-800 hover:bg-forest-50"
    >
      Imprimer la liste
    </button>
  );
}
