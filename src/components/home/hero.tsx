import { Leaf, Snowflake, Truck } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import { Container } from "@/components/ui/layout-primitives";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Bannière d'accueil.
 *
 * Il n'y a pas de visuel à droite, et c'est délibéré. Un logo employé comme
 * image principale trahit surtout l'absence de photographie — d'autant qu'il
 * apparaît déjà dans l'en-tête, à quelques centimètres. Tant que les vraies
 * photos produit ne sont pas disponibles, la bannière assume d'être
 * typographique : le titre porte, le texte respire, et rien ne fait semblant.
 *
 * Quand les photographies arriveront, elles prendront la place du motif à
 * droite, ou passeront en fond pleine largeur avec un voile assombrissant.
 */
export async function Hero() {
  const t = await getTranslations("home");

  const trust = [
    { Icon: Leaf, label: t("trust.sourcing") },
    { Icon: Snowflake, label: t("trust.coldChain") },
    { Icon: Truck, label: t("trust.pickup") },
  ];

  return (
    <section className="relative overflow-hidden bg-cream-200 text-forest-900">
      <div className="flex">
        <div className="min-w-0 flex-1">
          <Container>
            <div className="relative py-16 lg:py-24">
              <p className="text-xs font-semibold tracking-wide text-rust-700 uppercase">
                {t("hero.eyebrow")}
              </p>

              <h1 className="mt-4 max-w-[20ch] font-display text-[2.5rem] leading-[1.05] font-semibold lg:text-[4.25rem]">
                {t("hero.title")}
              </h1>

              <p className="mt-6 max-w-[38rem] text-base text-forest-900/80 lg:text-xl">
                {t("hero.subtitle")}
              </p>

              <div className="mt-9 flex flex-wrap gap-3">
                <Link
                  href="/boutique"
                  className={cn(
                    buttonVariants({ variant: "primary", size: "lg" }),
                  )}
                >
                  {t("hero.ctaPrimary")}
                </Link>
                <Link
                  href="/nouveautes"
                  className={cn(
                    buttonVariants({ size: "lg" }),
                    "border-2 border-forest-800 bg-transparent text-forest-900 hover:bg-cream-100",
                  )}
                >
                  {t("hero.ctaSecondary")}
                </Link>
              </div>

              {/* Les trois engagements ferment la bannière sur toute la largeur :
              ils lui donnent son assise, à la place du panneau retiré. */}
              <ul className="mt-14 grid gap-5 border-t border-forest-800/20 pt-8 sm:grid-cols-3">
                {trust.map(({ Icon, label }) => (
                  <li
                    key={label}
                    className="flex items-start gap-2.5 text-sm text-forest-900/85"
                  >
                    <Icon
                      aria-hidden="true"
                      className="mt-0.5 size-4 shrink-0 text-rust-700"
                    />
                    {label}
                  </li>
                ))}
              </ul>
            </div>
          </Container>
        </div>
        <div
          aria-hidden="true"
          className="w-[7.5%] shrink-0 bg-[length:500%_auto] bg-[position:50%_0] bg-repeat-y lg:w-[15%] lg:bg-cover lg:bg-center lg:bg-no-repeat"
          style={{ backgroundImage: "url(/pagne-hero.webp)" }}
        />
      </div>
    </section>
  );
}
