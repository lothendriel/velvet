/**
 * One Lightning payment helper for Velvet tips and paid messages.
 *
 * Builds a NIP-57 zap request for a creator's profile (no `a` or `e` tag, so it
 * can never unlock a locked post), optionally tagged with a Velvet purpose. The
 * invoice is checked against the approved amount and the zap request before any
 * wallet is touched, the same safety checks as the existing zap flow.
 */
import type { NostrEvent, NostrSigner } from '@nostrify/nostrify';
import type { WebLNProvider } from '@webbtc/webln-types';
import { assertInvoiceAmount, invoiceCommitsTo } from '@/lib/bolt11';
import { resolveLnurlPay } from '@/lib/lnurlPay';
import { VELVET_PURPOSE_TAG } from '@/lib/velvetMessages';

/**
 * Relays a creator's Lightning service is likely to publish receipts to, in addition to the fan's.
 * Velvet's default relays are used, so a receipt is found even when one of the relays is down.
 */
export const RECEIPT_RELAYS = ['wss://relay.ditto.pub/', 'wss://relay.dreamith.to/', 'wss://relay.primal.net/', 'wss://nos.lol/'];

/** Longest callback URL we send. Longer URLs are often rejected by servers before they reach the app. */
const MAX_CALLBACK_URL_LENGTH = 2000;

export interface ProfilePaymentRequest {
  /** The creator receiving the payment. */
  recipientPubkey: string;
  /** Lightning source from the creator's kind 0 profile. */
  lud16?: string;
  lud06?: string;
  amountSats: number;
  comment: string;
  /** Velvet purpose tag, for example "message". Omit for a plain tip. */
  purpose?: string;
  relays: string[];
}

export interface PreparedInvoice {
  invoice: string;
  /** Payment hash of the invoice, hex. Settling this hash is the proof of payment. */
  paymentHash: string;
  /** LUD-21 verify URL from the Lightning service, when it offers one. Reports whether the invoice is settled. */
  verifyUrl?: string;
  /** The signed zap request. Kept for reference. */
  zapRequest: NostrEvent;
}

/** Ask the creator's Lightning service for an invoice for a zap request. Throws on any mismatch. */
export async function prepareProfileInvoice(signer: NostrSigner, req: ProfilePaymentRequest): Promise<PreparedInvoice> {
  const params = await resolveLnurlPay({ lud16: req.lud16, lud06: req.lud06 });
  if (!params.allowsNostr || !params.nostrPubkey) {
    throw new Error("This creator's lightning address does not accept zaps.");
  }
  const amountMsat = req.amountSats * 1000;
  if (amountMsat < params.minSendable || amountMsat > params.maxSendable) {
    throw new Error(`This lightning address accepts between ${Math.ceil(params.minSendable / 1000)} and ${Math.floor(params.maxSendable / 1000)} sats.`);
  }

  // A profile zap (NIP-57 kind 9734): tag the recipient only. An `e` or `a` tag would
  // make it a post payment, which is how a tip could wrongly unlock a locked post.
  const tags: string[][] = [
    ['relays', ...req.relays],
    ['amount', String(amountMsat)],
    ['p', req.recipientPubkey],
  ];
  if (req.purpose) tags.push([VELVET_PURPOSE_TAG, req.purpose]);
  const unsigned = {
    kind: 9734,
    content: req.comment,
    tags,
    created_at: Math.floor(Date.now() / 1000),
  };

  const zapRequest = await signer.signEvent(unsigned);
  const url = new URL(params.callback);
  url.searchParams.set('amount', String(amountMsat));
  url.searchParams.set('nostr', JSON.stringify(zapRequest));

  // The zap request travels in the URL. Very long URLs are rejected by some servers and proxies,
  // which the browser reports only as "Failed to fetch". Fail with a clear message instead.
  const href = url.toString();
  if (href.length > MAX_CALLBACK_URL_LENGTH) {
    throw new Error('The payment request is too long for this creator’s Lightning service. Try fewer relays in your Velvet relay settings.');
  }

  let res: Response;
  try {
    res = await fetch(href);
  } catch {
    throw new Error("Could not reach this creator's Lightning service. Check your connection and try again.");
  }
  const body = (await res.json()) as { pr?: unknown; reason?: unknown; verify?: unknown };
  if (!res.ok) throw new Error(`Lightning service error: ${typeof body.reason === 'string' ? body.reason : res.status}`);
  if (typeof body.pr !== 'string') throw new Error('Lightning service did not return an invoice.');

  // The recipient picked this endpoint, so the invoice is not trusted until checked:
  // it must charge exactly the approved amount and commit to this zap request.
  const decoded = assertInvoiceAmount(body.pr, amountMsat);
  if (!invoiceCommitsTo(decoded, [JSON.stringify(zapRequest), params.metadata])) {
    throw new Error('Lightning service returned an invoice for a different request. Payment cancelled.');
  }
  if (!decoded.paymentHash) throw new Error('Lightning service returned an invoice without a payment hash.');

  // The verify URL must be HTTPS. It is only used to read whether the invoice is settled.
  let verifyUrl: string | undefined;
  if (typeof body.verify === 'string') {
    try {
      const parsed = new URL(body.verify);
      if (parsed.protocol === 'https:') verifyUrl = parsed.toString();
    } catch {
      verifyUrl = undefined;
    }
  }
  return { invoice: body.pr, paymentHash: decoded.paymentHash.toLowerCase(), verifyUrl, zapRequest };
}

/**
 * Check with the Lightning service whether an invoice has been paid (LUD-21).
 * Returns true only when the service reports the invoice settled. Relays are not involved.
 */
export async function invoiceSettled(verifyUrl: string): Promise<boolean> {
  const res = await fetch(verifyUrl);
  if (!res.ok) return false;
  const body = (await res.json()) as { settled?: unknown; status?: unknown };
  return body.settled === true;
}

/** Pay an invoice through WebLN when available. Returns false when there is no wallet to pay with. */
export async function payWithWebLN(webln: WebLNProvider | null, invoice: string): Promise<boolean> {
  if (!webln) return false;
  let provider = webln;
  if (webln.enable) {
    const enabled = (await webln.enable()) as WebLNProvider | undefined;
    if (enabled) provider = enabled;
  }
  await provider.sendPayment(invoice);
  return true;
}
