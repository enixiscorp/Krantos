// ============================================================
// Krantos Platform — WhatsApp Messages Library
// Messages préparés contextuels, polis et professionnels
// ============================================================

import type { ApplianceInput, Product } from '../lib/supabase';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ClientInfo {
  displayName: string;   // Le nom ou prénom selon le choix du client
  phone: string;
  location: string;
}

export interface VendorInfo {
  name: string;
  phone: string;
}

export type MessageContext =
  | 'info_request'          // Client demande des infos sur un produit
  | 'purchase_intent'       // Client exprime l'intention d'acheter
  | 'vendor_followup'       // Vendeur reprend contact après vente
  | 'vendor_followup_info'  // Vendeur reprend contact après demande d'info
  | 'admin_followup';       // Admin fait le suivi sur une vente

// ---------------------------------------------------------------------------
// Messages CLIENT → VENDEUR
// ---------------------------------------------------------------------------

/**
 * Message envoyé par le client vers le vendeur pour demander des informations.
 */
export function buildClientInfoRequestMessage(
  client: ClientInfo,
  appliances: ApplianceInput[],
  totalWatts: number,
  totalKVA: number,
  product: Product
): string {
  const applianceList = appliances
    .map((a) => `• ${a.name} × ${a.quantity}`)
    .join('\n');

  const formattedPrice = Number(product.price).toLocaleString('fr-FR');

  return (
    `Bonjour 👋\n\n` +
    `Je suis *${client.displayName}*, et j'ai utilisé Krantos pour calculer mes besoins en énergie.\n\n` +
    `📍 *Localisation :* ${client.location}\n` +
    `📞 *Téléphone :* ${client.phone}\n\n` +
    `⚡ *Mon besoin estimé :* ${totalWatts} W — *${totalKVA.toFixed(2)} kVA*\n\n` +
    `🔌 *Mes appareils :*\n${applianceList}\n\n` +
    `🛒 *Produit recommandé :* ${product.name}\n` +
    `💰 *Prix affiché :* ${formattedPrice} FCFA\n\n` +
    `Je souhaiterais obtenir plus d'informations sur ce produit et discuter de la possibilité d'acquisition. Merci 🙏`
  );
}

/**
 * Message envoyé par le client vers le vendeur avec intention d'achat directe.
 */
export function buildClientPurchaseIntentMessage(
  client: ClientInfo,
  appliances: ApplianceInput[],
  totalWatts: number,
  totalKVA: number,
  product: Product
): string {
  const applianceList = appliances
    .map((a) => `• ${a.name} × ${a.quantity}`)
    .join('\n');

  const formattedPrice = Number(product.price).toLocaleString('fr-FR');

  return (
    `Bonjour 👋\n\n` +
    `Je suis *${client.displayName}*, j'ai effectué une simulation sur *Krantos* et je suis intéressé(e) par votre produit.\n\n` +
    `📍 *Ma localisation :* ${client.location}\n` +
    `📞 *Mon téléphone :* ${client.phone}\n\n` +
    `⚡ *Mon besoin :* ${totalWatts} W (${totalKVA.toFixed(2)} kVA)\n\n` +
    `🔌 *Mes appareils :*\n${applianceList}\n\n` +
    `✅ *Produit souhaité :* *${product.name}* — ${formattedPrice} FCFA\n\n` +
    `Je souhaite passer commande. Pouvez-vous me donner les prochaines étapes ? Merci beaucoup ! 😊`
  );
}

// ---------------------------------------------------------------------------
// Messages VENDEUR → CLIENT (suivi post-contact)
// ---------------------------------------------------------------------------

/**
 * Message du vendeur vers le client pour faire le suivi après une demande d'info.
 * Objectif : qualifier le prospect et savoir si la vente a été conclue.
 */
export function buildVendorFollowupInfoMessage(
  vendor: VendorInfo,
  clientName: string,
  productName: string
): string {
  return (
    `Bonjour *${clientName}* 👋\n\n` +
    `Je suis *${vendor.name}*, votre conseiller Krantos.\n\n` +
    `Vous m'aviez contacté(e) concernant le produit *${productName}*. J'espère que nos échanges vous ont été utiles 😊\n\n` +
    `Je me permets de reprendre contact pour savoir si vous avez pu trouver la solution qui vous convient :\n\n` +
    `👉 Avez-vous pu finaliser votre acquisition ?\n` +
    `👉 Avez-vous encore des questions auxquelles je peux répondre ?\n\n` +
    `N'hésitez pas, je suis disponible pour vous accompagner. À bientôt ! 🙏`
  );
}

/**
 * Message du vendeur vers le client après une vente présumée conclue.
 * Objectif : confirmer la vente et maintenir la relation client.
 */
export function buildVendorFollowupSaleMessage(
  vendor: VendorInfo,
  clientName: string,
  productName: string
): string {
  return (
    `Bonjour *${clientName}* 👋\n\n` +
    `Je suis *${vendor.name}*, votre partenaire Krantos.\n\n` +
    `Suite à notre échange concernant le *${productName}*, je souhaitais m'assurer que tout s'est bien passé pour vous 😊\n\n` +
    `✅ Avez-vous bien reçu votre matériel ?\n` +
    `⭐ Êtes-vous satisfait(e) de votre achat ?\n` +
    `🔧 Avez-vous besoin d'assistance pour l'installation ou la mise en service ?\n\n` +
    `Votre satisfaction est notre priorité. Je reste à votre disposition ! 🙏\n\n` +
    `_Cordialement, ${vendor.name} — Partenaire Krantos_`
  );
}

// ---------------------------------------------------------------------------
// Messages ADMIN / GESTIONNAIRE → CLIENT (suivi qualité)
// ---------------------------------------------------------------------------

/**
 * Message de l'admin/gestionnaire Krantos pour suivre le déroulement d'une vente.
 * Envoyé depuis le portail admin.
 */
export function buildAdminFollowupMessage(
  clientName: string,
  vendorName: string,
  productName: string
): string {
  return (
    `Bonjour *${clientName}* 👋\n\n` +
    `Je suis de l'équipe *Krantos*, la plateforme qui vous a mis en relation avec *${vendorName}*.\n\n` +
    `Nous prenons soin d'assurer la qualité de chaque expérience sur notre plateforme. À ce titre, nous souhaitions prendre de vos nouvelles concernant votre demande pour le produit *${productName}*.\n\n` +
    `🌟 *Quelques questions rapides :*\n` +
    `• La prise de contact avec le vendeur s'est-elle bien passée ?\n` +
    `• Avez-vous pu conclure votre acquisition ?\n` +
    `• Êtes-vous satisfait(e) du service reçu ?\n\n` +
    `Vos retours nous aident à améliorer continuellement notre service. Merci pour votre confiance ! 🙏\n\n` +
    `_L'équipe Krantos_`
  );
}

// ---------------------------------------------------------------------------
// Namespace export
// ---------------------------------------------------------------------------

export const WhatsAppMessages = {
  buildClientInfoRequestMessage,
  buildClientPurchaseIntentMessage,
  buildVendorFollowupInfoMessage,
  buildVendorFollowupSaleMessage,
  buildAdminFollowupMessage,
};
