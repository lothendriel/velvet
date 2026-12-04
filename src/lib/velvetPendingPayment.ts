/**
 * A paid message whose send has not finished yet, kept in local storage so a reload does not lose the
 * payment proof. The proof is the preimage the wallet returned, so the fan can retry without paying again.
 *
 * Stored per fan and creator. Cleared as soon as the message sends or the fan discards it.
 */
import { isValidProof } from '@/lib/velvetMessages';

export interface SavedPaidMessage {
  body: string;
  invoice: string;
  paymentHash: string;
  preimage: string;
  verifyUrl: string;
  amount: number;
  savedAt: number;
}

function storageKey(fanPubkey: string, creatorPubkey: string): string {
  return `velvet:pending-paid-message:${fanPubkey}:${creatorPubkey}`;
}

/** Read the saved payment. Returns undefined for anything missing, malformed, or with a proof that does not check out. */
export function readPendingPayment(fanPubkey: string, creatorPubkey: string): SavedPaidMessage | undefined {
  try {
    const raw = localStorage.getItem(storageKey(fanPubkey, creatorPubkey));
    if (!raw) return undefined;
    const data = JSON.parse(raw) as Partial<SavedPaidMessage>;
    if (
      typeof data.body !== 'string' || typeof data.invoice !== 'string' || typeof data.paymentHash !== 'string' ||
      typeof data.preimage !== 'string' || typeof data.verifyUrl !== 'string' || typeof data.amount !== 'number' ||
      typeof data.savedAt !== 'number'
    ) {
      return undefined;
    }
    // Never resume with a proof that does not match its payment hash.
    if (!isValidProof(data.paymentHash, data.preimage)) return undefined;
    return data as SavedPaidMessage;
  } catch {
    return undefined;
  }
}

/** Save a paid message until it sends. Storage can be unavailable; the in-memory state still works then. */
export function writePendingPayment(fanPubkey: string, creatorPubkey: string, payment: SavedPaidMessage): void {
  try {
    localStorage.setItem(storageKey(fanPubkey, creatorPubkey), JSON.stringify(payment));
  } catch {
    // Storage full or disabled. The payment is still held in memory for this session.
  }
}

/** Forget the saved payment. Called after a successful send, or when the fan discards the message. */
export function clearPendingPayment(fanPubkey: string, creatorPubkey: string): void {
  try {
    localStorage.removeItem(storageKey(fanPubkey, creatorPubkey));
  } catch {
    // Nothing to do if storage is unavailable.
  }
}
