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
import { VELVET_PURPOSE_TAG, pinnedVerifyUrl } from '@/lib/velvetMessages';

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
/**
 * The creator's Lightning address from their kind 0 profile. Throws when the profile is missing,
 * unreadable, or has no address.
 */
export async function fetchCreatorLightning(
  nostr: { query: (filters: { kinds: number[]; authors: string[]; limit: number }[], opts: { signal: AbortSignal }) => Promise<{ content: string }[]> },
  creator: string,
  signal: AbortSignal = AbortSignal.timeout(8000),
): Promise<{ lud16?: string; lud06?: string }> {
  const events = await nostr.query([{ kinds: [0], authors: [creator], limit: 1 }], { signal });
  const event = events[0];
  if (!event) throw new Error("Could not load this creator's profile. Check your relay connection and try again.");
  let metadata: { lud16?: unknown; lud06?: unknown };
  try {
    metadata = JSON.parse(event.content) as { lud16?: unknown; lud06?: unknown };
  } catch {
    throw new Error("This creator's profile could not be read.");
  }
  const lud16 = typeof metadata.lud16 === 'string' && metadata.lud16.trim() ? metadata.lud16.trim() : undefined;
  const lud06 = typeof metadata.lud06 === 'string' && metadata.lud06.trim() ? metadata.lud06.trim() : undefined;
  if (!lud16 && !lud06) throw new Error("This creator has no Lightning address on their profile.");
  return { lud16, lud06 };
}

export interface PlainInvoice {
  invoice: string;
  /** Hex payment hash. SHA-256 of the preimage must equal this. */
  paymentHash: string;
  amountMsat: number;
  /** LUD-21 verify URL, pinned to the creator's LNURL host. Required for a message payment. */
  verifyUrl: string;
}

/**
 * A plain Lightning invoice for a creator's message block (LUD-06). No zap request is attached.
 * Once paid, its preimage proves payment without any relay or provider endpoint.
 * The invoice's description hash must equal SHA-256 of the creator's LNURL metadata, which binds
 * the invoice to that Lightning address.
 */
export async function prepareMessageInvoice(req: { lud16?: string; lud06?: string; amountSats: number }): Promise<PlainInvoice> {
  const params = await resolveLnurlPay({ lud16: req.lud16, lud06: req.lud06 });
  const amountMsat = req.amountSats * 1000;
  if (amountMsat < params.minSendable || amountMsat > params.maxSendable) {
    throw new Error(`This lightning address accepts between ${Math.ceil(params.minSendable / 1000)} and ${Math.floor(params.maxSendable / 1000)} sats.`);
  }
  const url = new URL(params.callback);
  url.searchParams.set('amount', String(amountMsat));

  let res: Response;
  try {
    res = await fetch(url.toString());
  } catch {
    throw new Error("Could not reach this creator's Lightning service. Check your connection and try again.");
  }
  const body = (await res.json()) as { pr?: unknown; reason?: unknown; verify?: unknown };
  if (!res.ok) throw new Error(`Lightning service error: ${typeof body.reason === 'string' ? body.reason : res.status}`);
  if (typeof body.pr !== 'string') throw new Error('Lightning service did not return an invoice.');

  // Untrusted until checked: exact amount, and bound to this Lightning address's metadata.
  const decoded = assertInvoiceAmount(body.pr, amountMsat);
  // Require a description hash here. invoiceCommitsTo accepts invoices without one, which would
  // leave the invoice unbound to this address.
  if (!decoded.descriptionHash || !invoiceCommitsTo(decoded, [params.metadata])) {
    throw new Error('Lightning service returned an invoice that is not bound to this address. Payment cancelled.');
  }
  if (!decoded.paymentHash) throw new Error('Lightning service returned an invoice without a payment hash.');

  // Messages need LUD-21 so the creator's client can confirm settlement. Without it, a proof cannot be checked.
  const verifyUrl = typeof body.verify === 'string' ? pinnedVerifyUrl(body.verify, params.callback) : undefined;
  if (!verifyUrl) {
    throw new Error("This creator's Lightning service does not support payment checks, so messages cannot be paid for right now.");
  }
  return { invoice: body.pr, paymentHash: decoded.paymentHash.toLowerCase(), amountMsat, verifyUrl };
}

/**
 * Check with the Lightning service whether an invoice has been paid (LUD-21). Returns true only
 * when the service reports the invoice settled. Any failure counts as not settled.
 */
export async function invoiceSettled(verifyUrl: string): Promise<boolean> {
  try {
    const res = await fetch(verifyUrl, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return false;
    const body = (await res.json()) as { settled?: unknown };
    return body.settled === true;
  } catch {
    return false;
  }
}

/**
 * Pay an invoice through WebLN when available. Returns the preimage the wallet received, which
 * proves payment. Returns undefined when there is no wallet, or the wallet did not return one.
 */
export async function payWithWebLN(webln: WebLNProvider | null, invoice: string): Promise<{ preimage?: string } | undefined> {
  if (!webln) return undefined;
  let provider = webln;
  if (webln.enable) {
    const enabled = (await webln.enable()) as WebLNProvider | undefined;
    if (enabled) provider = enabled;
  }
  const result = (await provider.sendPayment(invoice)) as { preimage?: unknown } | undefined;
  return typeof result?.preimage === 'string' ? { preimage: result.preimage } : {};
}
