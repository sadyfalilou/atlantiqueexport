import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  experimental: {
    // Par défaut, Next refuse un envoi de Server Action au-delà de 1 Mo, donc
    // presque toute photo d'appareil. Les photos du catalogue sont plafonnées
    // à 5 Mo chacune dans l'action ; cinq d'un coup, cela fait 25 Mo.
    serverActions: {
      bodySizeLimit: "25mb",
      // Le site répond sous deux noms (avec et sans « www »). Next compare
      // l'en-tête d'origine à l'hôte transmis par le proxy et rejette tout
      // formulaire dont les deux diffèrent : sans ces deux domaines, panier,
      // commande, précommande et connexion échouent sur l'une des adresses.
      allowedOrigins: ["atlantiqueexport.com", "www.atlantiqueexport.com"],
    },
  },
  images: {
    formats: ["image/avif", "image/webp"],
    // Les photos de produits viennent du bucket `produits` de Supabase Storage.
    // Le domaine est déduit de l'URL du projet plutôt qu'écrit en dur : changer
    // de projet Supabase ne demande alors qu'une variable d'environnement.
    remotePatterns: process.env.NEXT_PUBLIC_SUPABASE_URL
      ? [
          {
            protocol: "https" as const,
            hostname: new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).hostname,
            pathname: "/storage/v1/object/public/**",
          },
        ]
      : [],
  },
};

export default withNextIntl(nextConfig);
