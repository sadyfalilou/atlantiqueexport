import type { Metadata } from "next";
import { requireSection } from "@/lib/admin/guard";
import { getSiteSettings } from "@/lib/catalog/queries";
import { AnnouncementForm } from "@/components/admin/announcement-form";

export const metadata: Metadata = { title: "Réglages" };
export const dynamic = "force-dynamic";

const DEFAULT_ANNOUNCEMENT = "Ramassage et livraison locale";

export default async function AdminSettingsPage() {
  await requireSection("/admin/reglages");
  const settings = await getSiteSettings();

  return (
    <div>
      <h1 className="font-display text-[1.75rem] font-semibold text-forest-900">Réglages</h1>
      <p className="mt-1 text-sm text-muted">Ce qui s&apos;affiche sur l&apos;ensemble du site.</p>

      <section className="mt-8 rounded-lg border border-line bg-surface p-5">
        <h2 className="font-display text-lg font-semibold text-forest-900">Barre d&apos;annonce</h2>
        <p className="mt-1 text-sm text-muted">
          La phrase tout en haut de chaque page. La version anglaise reste celle du site.
        </p>
        <AnnouncementForm text={settings.announcementFr ?? DEFAULT_ANNOUNCEMENT} />
      </section>
    </div>
  );
}
