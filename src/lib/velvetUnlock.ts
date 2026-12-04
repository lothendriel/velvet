/**
 * Unlock flow for Velvet locked posts.
 *
 * Two payment kinds are supported, and both end with the same grant:
 *
 *  - Zap (NIP-57): the fan zaps the post's author for the post's price. The
 *    zap request references the post's address (`a` tag), and the author's
 *    Lightning service publishes a kind 9735 receipt.
 *  - Plain Lightning invoice: the author creates a BOLT11 invoice for the
 *    price. Payment is proven by the preimage, which must hash (SHA-256) to
 *    the invoice's payment hash. Holding the preimage only happens after the
 *    wallet actually paid.
 *
 * In both cases the fan gets the post's content key, NIP-44 encrypted to the
 * fan. The creator publishes that as a grant event (kind 7963) for each paid
 * fan, so a paid fan can decrypt the post and nobody else can.
 */
import type { NostrEvent } from '@nostrify/nostrify';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { decodeBolt11 } from '@/lib/bolt11';

/** Regular kind for a per-fan content key grant. Documented in NIP.md. */
export const VELVET_GRANT_KIND = 7963;

/** Build the `a` tag value that identifies a Velvet post. */
export function postAddress(authorPubkey: string, postId: string): string {
  return `35421:${authorPubkey}:${postId}`;
}

/** Verify a plain-invoice payment proof: the preimage must hash to the invoice's payment hash. */
export function verifyPreimage(invoice: string, preimageHex: string): boolean {
  if (!/^[0-9a-f]{64}$/i.test(preimageHex)) return false;
  const decoded = decodeBolt11(invoice);
  if (!decoded.paymentHash) return false;
  const computed = bytesToHex(sha256(hexToBytes(preimageHex)));
  return computed === decoded.paymentHash.toLowerCase();
}

/**
 * Check whether a kind 9735 zap receipt pays for a given post.
 *
 * The receipt must:
 *  - be signed by the author's recipient pubkey (the `P` tag must be the zap sender).
 *  - reference the post by `a` tag and be addressed to the author (`p` tag).
 *  - carry a zap request (`description`) from the fan, whose amount equals the price exactly.
 *
 * The author's LNURL service is the signer of the receipt. Callers must check that
 * the receipt's signer equals the author's advertised `nostrPubkey`.
 */
export interface ReceiptCheckOptions {
  authorPubkey: string;
  postId: string;
  priceSats: number;
  fanPubkey: string;
  nostrServicePubkey: string;
}

/**
 * Amount in millisats that a valid receipt for this post and fan actually paid,
 * taken from the zap request. Returns undefined when the receipt is not a valid
 * payment record for this post and fan.
 */
export function receiptPaidMsat(receipt: NostrEvent, options: ReceiptCheckOptions): number | undefined {
  if (receipt.kind !== 9735) return undefined;
  if (receipt.pubkey !== options.nostrServicePubkey) return undefined;

  const tag = (name: string) => receipt.tags.find(([n]) => n === name)?.[1];
  const address = postAddress(options.authorPubkey, options.postId);
  if (tag('p') !== options.authorPubkey) return undefined;
  if (tag('a') !== address) return undefined;

  const description = tag('description');
  if (!description) return undefined;
  let request: NostrEvent;
  try {
    request = JSON.parse(description) as NostrEvent;
  } catch {
    return undefined;
  }
  if (request.kind !== 9734 || request.pubkey !== options.fanPubkey) return undefined;
  if (!request.tags.some(([n, v]) => n === 'a' && v === address)) return undefined;

  const amountMsat = Number(request.tags.find(([n]) => n === 'amount')?.[1]);
  return Number.isFinite(amountMsat) ? amountMsat : undefined;
}

/**
 * Check whether a kind 9735 zap receipt pays for a given post. The zap must pay
 * exactly the price the creator set. Overpayments and underpayments don't unlock.
 */
export function zapReceiptPaysPost(receipt: NostrEvent, options: ReceiptCheckOptions): boolean {
  const paidMsat = receiptPaidMsat(receipt, options);
  return paidMsat !== undefined && paidMsat === options.priceSats * 1000;
}

/** Build the tags for a grant event addressed to one fan. */
export function buildGrantTags(options: { postId: string; fanPubkey: string; authorPubkey: string }): string[][] {
  return [
    ['d', `${options.postId}:${options.fanPubkey}`],
    ['a', postAddress(options.authorPubkey, options.postId)],
    ['p', options.fanPubkey],
    ['alt', 'Velvet access grant for a paid locked post.'],
  ];
}
