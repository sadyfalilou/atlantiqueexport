import { Button, EmailLayout, Heading, Panel, Text, emailColors as C } from "./layout";

/**
 * Courriels courts : avancement d'une commande, alertes, réinitialisation.
 * L'habillage vient de `EmailLayout` ; il ne reste ici que le texte.
 */

interface SimpleEmailProps {
  // Le nom est facultatif : une commande en ramassage n'en porte aucun, faute
  // d'adresse de livraison où le lire. « Bonjour, votre commande… » se lit
  // très bien ; « Bonjour , votre commande… » trahit un gabarit cassé.
  recipientName?: string | null;
  locale: "fr" | "en";
}

interface PasswordResetEmailProps extends SimpleEmailProps {
  resetLink: string;
  expiresIn: string;
}

interface StaffInviteEmailProps extends SimpleEmailProps {
  inviteLink: string;
  expiresIn: string;
}

/** « Bonjour Awa » ou « Bonjour » selon ce que la commande nous apprend. */
function greet(name: string | null | undefined, locale: "fr" | "en") {
  const hello = locale === "fr" ? "Bonjour" : "Hello";
  return name ? `${hello} ${name}` : hello;
}

/** Même principe pour les formules de remerciement. */
function thank(name: string | null | undefined, locale: "fr" | "en") {
  const thanks = locale === "fr" ? "Merci" : "Thank you";
  return name ? `${thanks} ${name}` : thanks;
}

function site() {
  return process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || "https://atlantiqueexport.com";
}

/* -------------------------------------------------------------------------- */
/* Avancement d'une commande                                                   */
/* -------------------------------------------------------------------------- */

export function PaymentConfirmedEmail({
  recipientName,
  orderNumber,
  locale,
}: SimpleEmailProps & { orderNumber: string }) {
  // Le numéro de commande n'est pas décoratif : c'est la seule chose qui
  // rattache l'accusé de réception au virement que la personne vient de faire.
  const t =
    locale === "fr"
      ? {
          title: "Votre paiement est confirmé",
          preview: `Virement reçu pour la commande ${orderNumber}`,
          message: `${thank(recipientName, "fr")}, nous avons bien reçu votre virement pour la commande ${orderNumber}.`,
          next: "Votre commande passe maintenant en préparation. Nous vous écrivons dès qu'elle est prête.",
          cta: "Suivre ma commande",
        }
      : {
          title: "Your payment is confirmed",
          preview: `Transfer received for order ${orderNumber}`,
          message: `${thank(recipientName, "en")}, we have received your transfer for order ${orderNumber}.`,
          next: "Your order now moves into preparation. We will write as soon as it is ready.",
          cta: "Track my order",
        };

  return (
    <EmailLayout title={t.title} preview={t.preview} locale={locale}>
      <Text>{t.message}</Text>
      <Text bottom={0}>{t.next}</Text>
      <Button href={`${site()}/${locale}/commande/${orderNumber}`}>{t.cta}</Button>
    </EmailLayout>
  );
}

export function OrderPreparingEmail({
  recipientName,
  orderNumber,
  locale,
}: SimpleEmailProps & { orderNumber: string }) {
  const t =
    locale === "fr"
      ? {
          title: "Votre commande est en préparation",
          preview: `Commande ${orderNumber} en cours de préparation`,
          message: `${greet(recipientName, "fr")}, votre commande ${orderNumber} est en cours de préparation.`,
          next: "Nous vous écrivons dès qu'elle est prête à partir.",
          cta: "Suivre ma commande",
        }
      : {
          title: "Your order is being prepared",
          preview: `Order ${orderNumber} is being prepared`,
          message: `${greet(recipientName, "en")}, your order ${orderNumber} is being prepared.`,
          next: "We will write as soon as it is ready to go.",
          cta: "Track my order",
        };

  return (
    <EmailLayout title={t.title} preview={t.preview} locale={locale}>
      <Text>{t.message}</Text>
      <Text bottom={0}>{t.next}</Text>
      <Button href={`${site()}/${locale}/commande/${orderNumber}`}>{t.cta}</Button>
    </EmailLayout>
  );
}

export function ReadyForPickupEmail({
  recipientName,
  orderNumber,
  pickupDetails,
  locale,
}: SimpleEmailProps & { orderNumber: string; pickupDetails: string }) {
  const t =
    locale === "fr"
      ? {
          title: "Votre commande vous attend",
          preview: `Commande ${orderNumber} prête pour le ramassage`,
          message: `${greet(recipientName, "fr")}, votre commande ${orderNumber} est prête pour le ramassage.`,
          detailsTitle: "Où et quand",
          cold: "Certains produits sont réfrigérés ou congelés : prévoyez un sac isotherme si le trajet du retour est long.",
          cta: "Voir ma commande",
        }
      : {
          title: "Your order is waiting for you",
          preview: `Order ${orderNumber} is ready for pickup`,
          message: `${greet(recipientName, "en")}, your order ${orderNumber} is ready for pickup.`,
          detailsTitle: "Where and when",
          cold: "Some products are chilled or frozen: bring an insulated bag if your trip home is long.",
          cta: "View my order",
        };

  return (
    <EmailLayout title={t.title} preview={t.preview} locale={locale}>
      <Text>{t.message}</Text>

      <Heading top={26}>{t.detailsTitle}</Heading>
      <Panel accent={C.forest}>
        <p
          style={{
            margin: 0,
            fontFamily:
              "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
            fontSize: "15px",
            lineHeight: 1.7,
            color: C.ink,
            whiteSpace: "pre-wrap",
          }}
        >
          {pickupDetails}
        </p>
      </Panel>

      <Text size={13} color={C.muted} bottom={0}>
        {t.cold}
      </Text>

      <Button href={`${site()}/${locale}/commande/${orderNumber}`}>{t.cta}</Button>
    </EmailLayout>
  );
}

export function InDeliveryEmail({
  recipientName,
  orderNumber,
  locale,
}: SimpleEmailProps & { orderNumber: string }) {
  const t =
    locale === "fr"
      ? {
          title: "Votre commande est en route",
          preview: `Commande ${orderNumber} en livraison`,
          message: `${greet(recipientName, "fr")}, votre commande ${orderNumber} est partie et arrive dans votre créneau de livraison.`,
          note: "Merci de rester joignable : le livreur peut vous appeler s'il ne trouve pas l'adresse.",
          cta: "Suivre ma commande",
        }
      : {
          title: "Your order is on its way",
          preview: `Order ${orderNumber} is out for delivery`,
          message: `${greet(recipientName, "en")}, your order ${orderNumber} has left and will arrive within your delivery window.`,
          note: "Please stay reachable: the driver may call if the address is hard to find.",
          cta: "Track my order",
        };

  return (
    <EmailLayout title={t.title} preview={t.preview} locale={locale}>
      <Text>{t.message}</Text>
      <Text size={14} color={C.muted} bottom={0}>
        {t.note}
      </Text>
      <Button href={`${site()}/${locale}/commande/${orderNumber}`}>{t.cta}</Button>
    </EmailLayout>
  );
}

export function OrderDeliveredEmail({
  recipientName,
  orderNumber,
  locale,
}: SimpleEmailProps & { orderNumber: string }) {
  const t =
    locale === "fr"
      ? {
          title: "Votre commande a été livrée",
          preview: `Commande ${orderNumber} livrée`,
          message: `${greet(recipientName, "fr")}, votre commande ${orderNumber} a été livrée.`,
          cold: "Pensez à ranger sans tarder les produits réfrigérés et congelés.",
          thanks:
            "Merci de votre confiance. Si quelque chose ne va pas, écrivez-nous : nous répondons à chaque message.",
          cta: "Commander à nouveau",
        }
      : {
          title: "Your order has been delivered",
          preview: `Order ${orderNumber} delivered`,
          message: `${greet(recipientName, "en")}, your order ${orderNumber} has been delivered.`,
          cold: "Remember to store the chilled and frozen products right away.",
          thanks:
            "Thank you for your trust. If anything is wrong, write to us: we answer every message.",
          cta: "Order again",
        };

  return (
    <EmailLayout title={t.title} preview={t.preview} locale={locale}>
      <Text>{t.message}</Text>
      <Text size={14}>{t.cold}</Text>
      <Text size={14} bottom={0}>
        {t.thanks}
      </Text>
      <Button href={`${site()}/${locale}/boutique`}>{t.cta}</Button>
    </EmailLayout>
  );
}

/**
 * Commande annulée faute de virement reçu dans le délai.
 *
 * Trois choses doivent y figurer, et rien de plus :
 *
 * 1. **Aucun montant n'a été prélevé.** C'est la première inquiétude de qui
 *    lit « annulée » : le message doit y répondre avant d'être posée.
 * 2. **Une porte de sortie si le virement a bien été envoyé.** Un virement
 *    parti tard, ou avec un mauvais message, existe ; laisser cette personne
 *    sans recours serait lui faire perdre son argent.
 * 3. **De quoi recommencer**, sans reproche ni relance commerciale.
 */
export function OrderExpiredEmail({
  recipientName,
  orderNumber,
  hours,
  locale,
}: SimpleEmailProps & { orderNumber: string; hours: number }) {
  const t =
    locale === "fr"
      ? {
          title: "Votre commande a été annulée",
          preview: `Commande ${orderNumber} — virement non reçu`,
          message: `${greet(recipientName, "fr")}, nous n'avons pas reçu le virement pour la commande ${orderNumber} dans le délai de ${hours} heures.`,
          released:
            "Les articles qui vous étaient réservés sont remis en vente, et la commande est annulée.",
          noCharge: "Aucun montant ne vous a été prélevé.",
          alreadySentTitle: "Vous avez pourtant envoyé le virement ?",
          alreadySent:
            "Cela arrive : un virement parti tardivement, ou dont le message ne portait pas le numéro de commande, peut nous échapper. Écrivez-nous en indiquant le numéro et la date de votre envoi — nous retrouverons votre paiement.",
          cta: "Repasser ma commande",
        }
      : {
          title: "Your order has been cancelled",
          preview: `Order ${orderNumber} — transfer not received`,
          message: `${greet(recipientName, "en")}, we did not receive the transfer for order ${orderNumber} within the ${hours}-hour window.`,
          released:
            "The items held for you are back on sale, and the order is cancelled.",
          noCharge: "No amount has been charged to you.",
          alreadySentTitle: "Did you send the transfer after all?",
          alreadySent:
            "It happens: a transfer sent late, or whose message did not carry the order number, can escape us. Write to us with the number and the date you sent it — we will find your payment.",
          cta: "Place my order again",
        };

  return (
    <EmailLayout title={t.title} preview={t.preview} locale={locale}>
      <Text>{t.message}</Text>
      <Text>{t.released}</Text>
      <Text bold bottom={0}>
        {t.noCharge}
      </Text>

      <Button href={`${site()}/${locale}/boutique`}>{t.cta}</Button>

      <Heading top={8}>{t.alreadySentTitle}</Heading>
      <Panel accent={C.mango}>
        <Text size={14} bottom={0}>
          {t.alreadySent}
        </Text>
      </Panel>
    </EmailLayout>
  );
}

/* -------------------------------------------------------------------------- */
/* Arrivages et stock                                                          */
/* -------------------------------------------------------------------------- */

export function PreorderConfirmationEmail({ recipientName, locale }: SimpleEmailProps) {
  const t =
    locale === "fr"
      ? {
          title: "Votre précommande est confirmée",
          preview: "Nous vous préviendrons dès l'arrivée du produit.",
          message: `${thank(recipientName, "fr")} pour votre précommande.`,
          next: "Nous vous écrivons dès que le produit arrive et qu'il est prêt à être récupéré ou livré.",
        }
      : {
          title: "Your preorder is confirmed",
          preview: "We will let you know as soon as the product arrives.",
          message: `${thank(recipientName, "en")} for your preorder.`,
          next: "We will write as soon as the product arrives and is ready to be picked up or delivered.",
        };

  return (
    <EmailLayout title={t.title} preview={t.preview} locale={locale}>
      <Text>{t.message}</Text>
      <Text bottom={0}>{t.next}</Text>
    </EmailLayout>
  );
}

export function ArrivalAvailableEmail({
  recipientName,
  productName,
  locale,
}: SimpleEmailProps & { productName: string }) {
  const t =
    locale === "fr"
      ? {
          title: "Votre arrivage est disponible",
          preview: `${productName} est arrivé.`,
          message: `${greet(recipientName, "fr")}, ${productName} est arrivé et peut être réservé.`,
          cta: "Voir les arrivages",
        }
      : {
          title: "Your arrival is available",
          preview: `${productName} has arrived.`,
          message: `${greet(recipientName, "en")}, ${productName} has arrived and can be reserved.`,
          cta: "View arrivals",
        };

  return (
    <EmailLayout title={t.title} preview={t.preview} locale={locale}>
      <Text bottom={0}>{t.message}</Text>
      <Button href={`${site()}/${locale}/arrivages`}>{t.cta}</Button>
    </EmailLayout>
  );
}

export function BackInStockEmail({
  recipientName,
  productName,
  locale,
}: SimpleEmailProps & { productName: string }) {
  const t =
    locale === "fr"
      ? {
          title: "De retour en stock",
          preview: `${productName} est de nouveau disponible.`,
          message: `${greet(recipientName, "fr")}, ${productName} est de retour en stock.`,
          note: "Les quantités sont limitées : nous prévenons toutes les personnes qui l'attendaient en même temps.",
          cta: "Voir le produit",
        }
      : {
          title: "Back in stock",
          preview: `${productName} is available again.`,
          message: `${greet(recipientName, "en")}, ${productName} is back in stock.`,
          note: "Quantities are limited: everyone waiting for it is notified at the same time.",
          cta: "View the product",
        };

  return (
    <EmailLayout title={t.title} preview={t.preview} locale={locale}>
      <Text>{t.message}</Text>
      <Text size={13} color={C.muted} bottom={0}>
        {t.note}
      </Text>
      <Button href={`${site()}/${locale}/boutique`}>{t.cta}</Button>
    </EmailLayout>
  );
}

/* -------------------------------------------------------------------------- */
/* Compte                                                                      */
/* -------------------------------------------------------------------------- */

export function PasswordResetEmail({
  recipientName,
  resetLink,
  expiresIn,
  locale,
}: PasswordResetEmailProps) {
  const t =
    locale === "fr"
      ? {
          title: "Réinitialisez votre mot de passe",
          preview: `Ce lien expire dans ${expiresIn}.`,
          message: `${greet(recipientName, "fr")}, vous avez demandé à réinitialiser votre mot de passe.`,
          cta: "Choisir un nouveau mot de passe",
          expires: `Ce lien expire dans ${expiresIn} et ne peut servir qu'une fois.`,
          warning:
            "Si vous n'êtes pas à l'origine de cette demande, ignorez ce message : votre mot de passe actuel reste valable, et personne n'y a eu accès.",
        }
      : {
          title: "Reset your password",
          preview: `This link expires in ${expiresIn}.`,
          message: `${greet(recipientName, "en")}, you asked to reset your password.`,
          cta: "Choose a new password",
          expires: `This link expires in ${expiresIn} and can only be used once.`,
          warning:
            "If you did not make this request, ignore this message: your current password remains valid, and no one gained access to it.",
        };

  return (
    <EmailLayout title={t.title} preview={t.preview} locale={locale}>
      <Text bottom={0}>{t.message}</Text>
      <Button href={resetLink}>{t.cta}</Button>
      <Text size={13} color={C.muted}>
        {t.expires}
      </Text>
      <Panel accent={C.danger}>
        <Text size={13} color={C.ink} bottom={0}>
          {t.warning}
        </Text>
      </Panel>
    </EmailLayout>
  );
}

/**
 * Invitation à rejoindre l'administration.
 *
 * Le compte existe déjà quand ce courriel part, mais il n'a pas de mot de
 * passe : le lien est le seul moyen d'en poser un. Dire pourquoi on reçoit ce
 * message compte autant que le bouton — un accès qu'on n'a pas demandé
 * ressemble sinon à une tentative d'hameçonnage.
 */
export function StaffInviteEmail({
  recipientName,
  inviteLink,
  expiresIn,
  locale,
}: StaffInviteEmailProps) {
  const t =
    locale === "fr"
      ? {
          title: "Votre accès à l'administration",
          preview: `Choisissez votre mot de passe — le lien expire dans ${expiresIn}.`,
          message: `${greet(recipientName, "fr")}, l'équipe d'Atlantique Export vous a donné accès à l'administration de la boutique.`,
          instruction:
            "Il reste à choisir votre mot de passe. Personne ne vous en enverra jamais un par courriel.",
          cta: "Choisir mon mot de passe",
          expires: `Ce lien expire dans ${expiresIn} et ne peut servir qu'une fois. Passé ce délai, utilisez « Mot de passe oublié ? » sur l'écran de connexion.`,
          later: `Ensuite, vous entrerez par ${site()}/admin/connexion.`,
          warning:
            "Si ce message vous surprend, ne cliquez sur rien et prévenez la personne qui gère la boutique.",
        }
      : {
          title: "Your access to the admin area",
          preview: `Choose your password — the link expires in ${expiresIn}.`,
          message: `${greet(recipientName, "en")}, the Atlantique Export team has given you access to the shop's admin area.`,
          instruction:
            "All that is left is to choose your password. Nobody will ever email you one.",
          cta: "Choose my password",
          expires: `This link expires in ${expiresIn} and can only be used once. After that, use “Mot de passe oublié ?” on the sign-in screen.`,
          later: `From then on, you sign in at ${site()}/admin/connexion.`,
          warning:
            "If this message is a surprise, do not click anything and tell whoever runs the shop.",
        };

  return (
    <EmailLayout title={t.title} preview={t.preview} locale={locale}>
      <Text>{t.message}</Text>
      <Text bottom={0}>{t.instruction}</Text>
      <Button href={inviteLink}>{t.cta}</Button>
      <Text size={13} color={C.muted}>
        {t.expires}
      </Text>
      <Text size={13} color={C.muted}>
        {t.later}
      </Text>
      <Panel accent={C.danger}>
        <Text size={13} color={C.ink} bottom={0}>
          {t.warning}
        </Text>
      </Panel>
    </EmailLayout>
  );
}

interface AdminNewOrderEmailProps {
  orderNumber: string;
  customerName: string | null;
  email: string;
  phone: string | null;
  fulfillmentLabel: string;
  total: string;
  items: Array<{ name: string; quantity: number; total: string }>;
  notes: string | null;
  adminLink: string;
}

/** Alerte interne : une commande vient d'être passée. Toujours en français. */
export function AdminNewOrderEmail({
  orderNumber,
  customerName,
  email,
  phone,
  fulfillmentLabel,
  total,
  items,
  notes,
  adminLink,
}: AdminNewOrderEmailProps) {
  return (
    <EmailLayout
      title={`Nouvelle commande ${orderNumber}`}
      preview={`${customerName ?? email} · ${total} · ${fulfillmentLabel}`}
      locale="fr"
    >
      <Text>Une nouvelle commande vient d&apos;être passée sur la boutique.</Text>
      <Panel>
        <Text bold bottom={4}>{orderNumber} · {total}</Text>
        <Text bottom={4}>{customerName ?? "Nom non renseigné"}</Text>
        <Text bottom={4}>{email}</Text>
        {phone ? <Text bottom={4}>{phone}</Text> : null}
        <Text bottom={0}>Réception : {fulfillmentLabel}</Text>
      </Panel>
      <Heading>Contenu</Heading>
      {items.map((item) => (
        <Text key={`${item.name}-${item.quantity}`} bottom={6}>
          {item.quantity} × {item.name} — {item.total}
        </Text>
      ))}
      {notes ? (
        <>
          <Heading>Instructions particulières</Heading>
          <Text>{notes}</Text>
        </>
      ) : null}
      <Button href={adminLink}>Ouvrir la commande</Button>
    </EmailLayout>
  );
}

interface AdminPreorderEmailProps {
  productName: string;
  variantLabel: string;
  quantity: number;
  customerName: string;
  email: string | null;
  phone: string | null;
  note: string | null;
  adminLink: string;
}

/** Alerte interne : une demande de précommande. Toujours en français. */
export function AdminPreorderEmail({
  productName,
  variantLabel,
  quantity,
  customerName,
  email,
  phone,
  note,
  adminLink,
}: AdminPreorderEmailProps) {
  return (
    <EmailLayout
      title={`Nouvelle précommande : ${productName}`}
      preview={`${customerName} · ${quantity} × ${variantLabel}`}
      locale="fr"
    >
      <Text>Une demande de précommande vient d&apos;être envoyée depuis le site.</Text>
      <Panel>
        <Text bold bottom={4}>{productName} · {variantLabel}</Text>
        <Text bottom={4}>Quantité : {quantity}</Text>
        <Text bottom={4}>{customerName}</Text>
        {email ? <Text bottom={4}>{email}</Text> : null}
        {phone ? <Text bottom={0}>{phone}</Text> : null}
      </Panel>
      {note ? (
        <>
          <Heading>Note du client</Heading>
          <Text>{note}</Text>
        </>
      ) : null}
      <Button href={adminLink}>Voir les précommandes</Button>
    </EmailLayout>
  );
}
