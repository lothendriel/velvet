/**
 * Pay-to-message and tips for Velvet creators.
 *
 * - Message price: the creator's public price for opening a message, stored as a
 *   kind 30078 app-data event (`d = velvet-message-price`).
 * - Message fee: a NIP-57 zap to the creator whose zap request carries the tag
 *   `["velvet-purpose", "message"]`. Only receipts with that tag open a thread, so
 *   a plain tip can never open a message.
 * - Messages: NIP-17 private direct messages (kind 14 rumor, kind 13 seal, kind
 *   1059 gift wrap). Each paid message names the receipt it was paid with.
 */
import { NSecSigner, type NostrEvent, type NostrSigner } from '@nostrify/nostrify';
import { getEventHash, generateSecretKey } from 'nostr-tools';

/** App-data kind for the creator's message price. Documented in NIP.md. */
export const VELVET_MESSAGE_PRICE_KIND = 30078;
export const VELVET_MESSAGE_PRICE_D = 'velvet-message-price';
/** Tag on a zap request that marks it as a message fee, not a tip or unlock. */
export const VELVET_PURPOSE_TAG = 'velvet-purpose';
export const VELVET_PURPOSE_MESSAGE = 'message';
/** Tag on a message rumor that names the zap receipt that paid for it. */
export const VELVET_RECEIPT_TAG = 'velvet-receipt';

/** Largest price a creator may set for a message, in sats. */
export const MAX_MESSAGE_PRICE_SATS = 100_000;
/** Largest single tip, in sats. */
export const MAX_TIP_SATS = 1_000_000;

/** Read a creator's message price from their own event. Returns undefined when messages are free or unset. */
export function parseMessagePrice(event: NostrEvent | undefined, creator: string): number | undefined {
  if (!event || event.kind !== VELVET_MESSAGE_PRICE_KIND || event.pubkey !== creator) return undefined;
  if (!event.tags.some(([n, v]) => n === 'd' && v === VELVET_MESSAGE_PRICE_D)) return undefined;
  const price = Number(event.tags.find(([n]) => n === 'price')?.[1]);
  return Number.isInteger(price) && price > 0 && price <= MAX_MESSAGE_PRICE_SATS ? price : undefined;
}

/** Tags for the price event a creator publishes. */
export function buildMessagePriceTags(priceSats: number): string[][] {
  return [
    ['d', VELVET_MESSAGE_PRICE_D],
    ['price', String(priceSats), 'sat'],
    ['alt', 'Velvet message price for a creator.'],
  ];
}

/**
 * Whether a zap receipt is a paid message fee from this fan to this creator.
 * The receipt must be signed by the creator's Lightning service, and the zap
 * request must carry the message purpose tag and the exact price.
 */
export function receiptPaysMessageFee(
  receipt: NostrEvent,
  options: { creatorPubkey: string; fanPubkey: string; priceSats: number; nostrServicePubkey: string },
): boolean {
  if (receipt.kind !== 9735 || receipt.pubkey !== options.nostrServicePubkey) return false;
  if (receipt.tags.find(([n]) => n === 'p')?.[1] !== options.creatorPubkey) return false;
  const description = receipt.tags.find(([n]) => n === 'description')?.[1];
  if (!description) return false;
  let request: NostrEvent;
  try {
    request = JSON.parse(description) as NostrEvent;
  } catch {
    return false;
  }
  if (request.kind !== 9734 || request.pubkey !== options.fanPubkey) return false;
  if (!request.tags.some(([n, v]) => n === VELVET_PURPOSE_TAG && v === VELVET_PURPOSE_MESSAGE)) return false;
  if (!request.tags.some(([n, v]) => n === 'p' && v === options.creatorPubkey)) return false;
  return Number(request.tags.find(([n]) => n === 'amount')?.[1]) === options.priceSats * 1000;
}

/** A kind 14 chat message (NIP-17 rumor). Unsigned, so its id is computed locally. */
export interface ChatRumor {
  id: string;
  kind: 14;
  pubkey: string;
  created_at: number;
  content: string;
  tags: string[][];
}

/** Build a message from the signed-in user to a creator, naming the receipt that paid for it. */
export function buildRumor(options: { senderPubkey: string; recipientPubkey: string; content: string; receiptId?: string }): ChatRumor {
  const tags: string[][] = [['p', options.recipientPubkey]];
  if (options.receiptId) tags.push([VELVET_RECEIPT_TAG, options.receiptId]);
  const base = {
    kind: 14 as const,
    pubkey: options.senderPubkey,
    created_at: Math.floor(Date.now() / 1000),
    content: options.content,
    tags,
  };
  return { ...base, id: getEventHash(base) };
}

/** Random timestamp up to two days in the past, so relays cannot see the real send time (NIP-59). */
function randomPastTimestamp(): number {
  return Math.floor(Date.now() / 1000) - Math.floor(Math.random() * 2 * 24 * 60 * 60);
}

/**
 * Seal and gift-wrap a rumor for a recipient. The seal is signed by the sender's
 * signer. The wrap is signed by a fresh throwaway key, so relays cannot link the
 * sender to the recipient.
 */
export async function giftWrapMessage(signer: NostrSigner, recipientPubkey: string, rumor: ChatRumor): Promise<NostrEvent> {
  if (!signer.nip44) throw new Error('Your signer does not support NIP-44 encryption.');
  const sealContent = await signer.nip44.encrypt(recipientPubkey, JSON.stringify(rumor));
  const seal = await signer.signEvent({ kind: 13, content: sealContent, tags: [], created_at: randomPastTimestamp() });

  const ephemeral = new NSecSigner(generateSecretKey());
  if (!ephemeral.nip44) throw new Error('Ephemeral signer does not support NIP-44 encryption.');
  const wrapContent = await ephemeral.nip44.encrypt(recipientPubkey, JSON.stringify(seal));
  return ephemeral.signEvent({ kind: 1059, content: wrapContent, tags: [['p', recipientPubkey]], created_at: randomPastTimestamp() });
}

/**
 * Open a gift wrap addressed to the signer. Returns the rumor only when the seal's
 * author matches the rumor's author, so a forged inner author is rejected.
 */
export async function unwrapMessage(signer: NostrSigner, wrap: NostrEvent): Promise<ChatRumor | undefined> {
  if (!signer.nip44 || wrap.kind !== 1059) return undefined;
  try {
    const seal = JSON.parse(await signer.nip44.decrypt(wrap.pubkey, wrap.content)) as NostrEvent;
    if (seal.kind !== 13) return undefined;
    const rumor = JSON.parse(await signer.nip44.decrypt(seal.pubkey, seal.content)) as ChatRumor;
    if (rumor.kind !== 14 || rumor.pubkey !== seal.pubkey) return undefined;
    return rumor;
  } catch {
    return undefined;
  }
}

/** The other party in a conversation, from the viewer's side. */
export function otherParty(rumor: ChatRumor, viewer: string): string {
  if (rumor.pubkey !== viewer) return rumor.pubkey;
  return rumor.tags.find(([n]) => n === 'p')?.[1] ?? viewer;
}
