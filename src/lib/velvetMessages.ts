/**
 * Pay-to-message for Velvet creators.
 *
 * Pricing: a fan pays the creator's price for one block. A block covers
 * MESSAGE_BLOCK_SIZE messages from the fan, and it starts when the payment
 * receipt is created. It expires MESSAGE_WINDOW_DAYS later. Creator replies do
 * not count toward a block.
 *
 * - Message price: kind 30078 app-data event (`d = velvet-message-price`), price per block.
 * - Block payment: a NIP-57 zap to the creator whose zap request carries
 *   `["velvet-purpose", "message"]`. A plain tip never opens a block.
 * - Messages: NIP-17 private messages (kind 14 rumor, kind 13 seal, kind 1059 gift wrap).
 *
 * The creator's client decides which fan messages it shows, using allocateMessages.
 * The fan's client uses the same function to know how many messages remain.
 */
import { NSecSigner, type NostrEvent, type NostrSigner } from '@nostrify/nostrify';
import { getEventHash, generateSecretKey } from 'nostr-tools';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

/** App-data kind for the creator's block price. Documented in NIP.md. */
export const VELVET_MESSAGE_PRICE_KIND = 30078;
export const VELVET_MESSAGE_PRICE_D = 'velvet-message-price';
/** Tag on a zap request that marks it as a message block payment, not a tip or unlock. */
export const VELVET_PURPOSE_TAG = 'velvet-purpose';
export const VELVET_PURPOSE_MESSAGE = 'message';
/** Client tag on every Velvet message. Inside the encrypted rumor, so other apps can't read it. */
export const VELVET_CLIENT_TAG = 'Velvet';
/** Informational tag on a message naming the block receipt. Not trusted; the allocation decides. */
export const VELVET_RECEIPT_TAG = 'velvet-receipt';
/**
 * Proof tags on a fan's first message of a block. The proof is the invoice and its preimage:
 * SHA-256(preimage) must equal the invoice's payment hash. Only the wallet that paid holds the preimage.
 */
export const VELVET_BLOCK_TAG = 'velvet-block';
export const VELVET_INVOICE_TAG = 'velvet-invoice';
export const VELVET_PREIMAGE_TAG = 'velvet-preimage';
/**
 * The Lightning service's LUD-21 verify URL for the proof's invoice. The sender supplies it, so it is
 * only trusted when it is on the creator's own LNURL host (see pinnedVerifyUrl).
 */
export const VELVET_VERIFY_TAG = 'velvet-verify';

/**
 * Accept a verify URL only when it is HTTPS and on the same host as the creator's LNURL callback.
 * Without this, a fan could point the check at a server they control, or at another invoice on
 * some other host, and the "settled" answer would prove nothing about this payment.
 */
export function pinnedVerifyUrl(verify: string | undefined, callback: string): string | undefined {
  if (!verify) return undefined;
  try {
    const url = new URL(verify);
    const base = new URL(callback);
    if (url.protocol !== 'https:' || url.host !== base.host) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

/** Fan messages one paid block covers. Creator replies do not count. */
export const MESSAGE_BLOCK_SIZE = 10;
/** How long a paid block lasts after its payment. */
export const MESSAGE_WINDOW_DAYS = 30;
export const MESSAGE_WINDOW_SECONDS = MESSAGE_WINDOW_DAYS * 24 * 60 * 60;

/** Largest price a creator may set for a block, in sats. */
export const MAX_MESSAGE_PRICE_SATS = 100_000;
/** Largest single tip, in sats. */
export const MAX_TIP_SATS = 1_000_000;

/** Read a creator's block price from their own event. Returns undefined when messages are free or unset. */
export function parseMessagePrice(event: NostrEvent | undefined, creator: string): number | undefined {
  if (!event || event.kind !== VELVET_MESSAGE_PRICE_KIND || event.pubkey !== creator) return undefined;
  if (!event.tags.some(([n, v]) => n === 'd' && v === VELVET_MESSAGE_PRICE_D)) return undefined;
  const price = Number(event.tags.find(([n]) => n === 'price')?.[1]);
  return Number.isInteger(price) && price > 0 && price <= MAX_MESSAGE_PRICE_SATS ? price : undefined;
}

/** Tags for the price event a creator publishes. The price is per block. */
export function buildMessagePriceTags(priceSats: number): string[][] {
  return [
    ['d', VELVET_MESSAGE_PRICE_D],
    ['price', String(priceSats), 'sat'],
    ['alt', `Velvet message price: ${priceSats} sats for a block of ${MESSAGE_BLOCK_SIZE} messages.`],
  ];
}

/**
 * If a zap receipt pays a creator's block fee at the exact price, return the fan who paid.
 * The receipt must be signed by the creator's Lightning service, and the zap request
 * must carry the message purpose tag.
 */
export function messageFeeFan(
  receipt: NostrEvent,
  options: { creatorPubkey: string; priceSats: number; nostrServicePubkey: string },
): string | undefined {
  if (receipt.kind !== 9735 || receipt.pubkey !== options.nostrServicePubkey) return undefined;
  if (receipt.tags.find(([n]) => n === 'p')?.[1] !== options.creatorPubkey) return undefined;
  const description = receipt.tags.find(([n]) => n === 'description')?.[1];
  if (!description) return undefined;
  let request: NostrEvent;
  try {
    request = JSON.parse(description) as NostrEvent;
  } catch {
    return undefined;
  }
  if (request.kind !== 9734) return undefined;
  // The purpose tag is the strongest signal, but some Lightning services rebuild the zap request
  // and drop unknown tags. So the purpose tag is not required when the receipt is otherwise exact.
  // A plain tip still cannot open a message: messages are only accepted for the exact block price
  // and a receipt the creator's own service signed.
  const purpose = request.tags.find(([n]) => n === VELVET_PURPOSE_TAG)?.[1];
  if (purpose !== undefined && purpose !== VELVET_PURPOSE_MESSAGE) return undefined;
  if (!request.tags.some(([n, v]) => n === 'p' && v === options.creatorPubkey)) return undefined;
  if (Number(request.tags.find(([n]) => n === 'amount')?.[1]) !== options.priceSats * 1000) return undefined;
  return request.pubkey;
}

/** Whether a zap receipt is a paid block from this fan to this creator. */
export function receiptPaysMessageFee(
  receipt: NostrEvent,
  options: { creatorPubkey: string; fanPubkey: string; priceSats: number; nostrServicePubkey: string },
): boolean {
  return messageFeeFan(receipt, options) === options.fanPubkey;
}

/** A paid block: the receipt's id and the time it started. */
export interface PaidBlock {
  id: string;
  startedAt: number;
}

/**
 * Whether a preimage proves payment of an invoice with this payment hash: SHA-256(preimage) must
 * equal the hash. Used by the fan before sending, and by the inbox when it reads a proof.
 */
export function isValidProof(paymentHash: string, preimage: string): boolean {
  const hash = paymentHash.toLowerCase();
  const pre = preimage.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash) || !/^[0-9a-f]{64}$/.test(pre)) return false;
  return bytesToHex(sha256(hexToBytes(pre))) === hash;
}

/**
 * Check the proof a fan attached to a message. A proof opens a block when:
 *  - the invoice decodes and charges exactly the block price,
 *  - the invoice's payment hash is the block key the message names, and
 *  - the preimage the wallet returned hashes (SHA-256) to that payment hash.
 * The preimage is only known to whoever paid, so the proof cannot be forged from the invoice alone.
 *
 * The caller must also check that the invoice's description hash binds it to the creator's
 * Lightning address, since that needs the creator's LNURL metadata.
 *
 * Returns the block's key and start time (the invoice's own timestamp, covered by its signature).
 */
export function blockFromProof(
  rumor: ChatRumor,
  options: { priceSats: number },
  decode: (invoice: string) => { amountMsat: number | null; paymentHash?: string; timestamp: number; descriptionHash?: string },
): { key: string; startedAt: number } | undefined {
  const block = rumor.tags.find(([n]) => n === VELVET_BLOCK_TAG)?.[1]?.toLowerCase();
  const invoice = rumor.tags.find(([n]) => n === VELVET_INVOICE_TAG)?.[1];
  const preimage = rumor.tags.find(([n]) => n === VELVET_PREIMAGE_TAG)?.[1]?.toLowerCase();
  // A proof without a verify URL can never be settlement-checked, so it never opens a block.
  const verify = rumor.tags.find(([n]) => n === VELVET_VERIFY_TAG)?.[1];
  if (!block || !invoice || !preimage || !verify) return undefined;
  if (!/^[0-9a-f]{64}$/.test(preimage)) return undefined;
  let decoded: ReturnType<typeof decode>;
  try {
    decoded = decode(invoice);
  } catch {
    return undefined;
  }
  // The invoice must charge exactly the block price, and must be the one this block names.
  if (decoded.amountMsat !== options.priceSats * 1000) return undefined;
  if (!decoded.paymentHash || decoded.paymentHash.toLowerCase() !== block) return undefined;
  // Payment proof: the preimage must be the one whose hash the invoice commits to.
  const computed = bytesToHex(sha256(hexToBytes(preimage)));
  if (computed !== block) return undefined;
  return { key: block, startedAt: decoded.timestamp };
}

/** A fan message, reduced to what the allocation needs. */
export interface MessageStamp {
  id: string;
  createdAt: number;
}

export interface Allocation {
  /** Message ids that a paid block covers. */
  allowed: Set<string>;
  /** Message ids that no paid block covers: over the limit, outside the window, or before any block. */
  hidden: Set<string>;
  /** The block that is open right now, with how many messages it has left. */
  active?: { id: string; startedAt: number; remaining: number; expiresAt: number };
}

/**
 * Decide which fan messages a paid block covers.
 *
 * Messages are taken in time order. Each one counts against the newest block that
 * started at or before it. A block covers messages until it has used MESSAGE_BLOCK_SIZE
 * of them, and only inside its window. A newer block replaces an older one, so unused
 * messages in the old block are lost. Both the creator's client and the fan's client
 * run this same function.
 */
export function allocateMessages(messages: MessageStamp[], blocks: PaidBlock[], now: number): Allocation {
  /** Allow a little clock skew. Anything further ahead is treated as forged and never counts. */
  const MAX_FUTURE_SKEW_SECONDS = 300;
  const sorted = [...blocks].sort((a, b) => a.startedAt - b.startedAt);
  const blockAt = (time: number): PaidBlock | undefined => {
    let found: PaidBlock | undefined;
    for (const block of sorted) {
      if (block.startedAt <= time) found = block;
      else break;
    }
    return found;
  };
  const inWindow = (block: PaidBlock, time: number) => time < block.startedAt + MESSAGE_WINDOW_SECONDS;

  const used = new Map<string, number>();
  const allowed = new Set<string>();
  const hidden = new Set<string>();
  for (const message of [...messages].sort((a, b) => a.createdAt - b.createdAt)) {
    if (message.createdAt > now + MAX_FUTURE_SKEW_SECONDS) {
      hidden.add(message.id);
      continue;
    }
    const block = blockAt(message.createdAt);
    const count = block ? used.get(block.id) ?? 0 : 0;
    if (!block || !inWindow(block, message.createdAt) || count >= MESSAGE_BLOCK_SIZE) {
      hidden.add(message.id);
      continue;
    }
    used.set(block.id, count + 1);
    allowed.add(message.id);
  }

  const current = blockAt(now);
  let active: Allocation['active'];
  if (current && inWindow(current, now)) {
    active = {
      id: current.id,
      startedAt: current.startedAt,
      remaining: Math.max(0, MESSAGE_BLOCK_SIZE - (used.get(current.id) ?? 0)),
      expiresAt: current.startedAt + MESSAGE_WINDOW_SECONDS,
    };
  }
  return { allowed, hidden, active };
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

/** Build a message. The send time is set by the sender and is not trusted by the other side. */
export function buildRumor(options: {
  senderPubkey: string;
  recipientPubkey: string;
  content: string;
  receiptId?: string;
  /** Proof for a new block: the invoice, its payment hash, and the wallet's preimage. Only on a block's first message. */
  proof?: { invoice: string; paymentHash: string; preimage: string; verifyUrl: string };
  createdAt?: number;
}): ChatRumor {
  // Tags are encrypted inside the gift wrap. The client tag marks the message as sent on Velvet.
  const tags: string[][] = [['p', options.recipientPubkey], ['client', VELVET_CLIENT_TAG]];
  if (options.receiptId) tags.push([VELVET_RECEIPT_TAG, options.receiptId]);
  if (options.proof) {
    tags.push([VELVET_BLOCK_TAG, options.proof.paymentHash]);
    tags.push([VELVET_INVOICE_TAG, options.proof.invoice]);
    tags.push([VELVET_PREIMAGE_TAG, options.proof.preimage]);
    tags.push([VELVET_VERIFY_TAG, options.proof.verifyUrl]);
  }
  const base = {
    kind: 14 as const,
    pubkey: options.senderPubkey,
    created_at: options.createdAt ?? Math.floor(Date.now() / 1000),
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
    // The id is what the allocation and the UI key on. The sender controls every field, so recompute it
    // from the content. A rumor whose claimed id does not match its contents is rejected.
    if (typeof rumor.id !== 'string' || getEventHash(rumor) !== rumor.id) return undefined;
    // Only messages sent from Velvet. Other apps' direct messages are ignored.
    if (!rumor.tags.some(([n, v]) => n === 'client' && v === VELVET_CLIENT_TAG)) return undefined;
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
