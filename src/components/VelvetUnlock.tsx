import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';
import QRCode from 'qrcode';
import { LockKeyhole, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useZaps } from '@/hooks/useZaps';
import { useWallet } from '@/hooks/useWallet';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { useAuthor } from '@/hooks/useAuthor';
import { resolveLnurlPay } from '@/lib/lnurlPay';
import { openVault, VELVET_VAULT_KIND, type VelvetPost } from '@/lib/velvetPosts';
import { VELVET_GRANT_KIND, buildGrantTags, receiptPaidMsat, zapReceiptPaysPost } from '@/lib/velvetUnlock';
import { keyFromBase64 } from '@/lib/velvetCrypto';

/**
 * Fan side: pay for a locked post with a zap, then wait for the receipt.
 *
 * The receipt only proves payment. The content key arrives separately as a grant
 * from the creator's client (see useGrantIssuer). Until that grant arrives, the
 * body stays hidden.
 */
/** How long the fan has to complete a payment before the unlock attempt is marked as not detected. */
export const PAYMENT_TIMEOUT_MS = 3 * 60 * 1000;

/** How often the receipt is re-checked while a payment is pending. */
const RECEIPT_POLL_MS = 5000;

type UnlockStatus =
  | { phase: 'idle' }
  | { phase: 'pending'; startedAt: number }
  | { phase: 'timeout' }
  | { phase: 'mismatch'; paidMsat: number };

export function UnlockButton({ post }: { post: VelvetPost }) {
  const { user } = useCurrentUser();
  const [status, setStatus] = useState<UnlockStatus>({ phase: 'idle' });
  // Bumped on "Try again" so the payment component mounts fresh and creates a new invoice.
  const [attempt, setAttempt] = useState(0);
  const [autoStart, setAutoStart] = useState(false);
  const queryClient = useQueryClient();
  const { nostr } = useNostr();

  const targetEvent: NostrEvent = post.event;
  const price = post.priceSats ?? 0;
  const pending = status.phase === 'pending';

  // While waiting, re-check the receipt and the creator's grant so the post opens as soon as access arrives.
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => {
      void queryClient.invalidateQueries({ queryKey: ['velvet-creator-posts', post.event.pubkey] });
      void queryClient.invalidateQueries({ queryKey: ['velvet-home-feed'] });
    }, RECEIPT_POLL_MS);
    return () => clearInterval(timer);
  }, [pending, post.event.pubkey, queryClient]);

  // Stop waiting after the timeout and report that no matching payment was detected.
  useEffect(() => {
    if (status.phase !== 'pending') return;
    const remaining = Math.max(0, status.startedAt + PAYMENT_TIMEOUT_MS - Date.now());
    const timer = setTimeout(() => setStatus({ phase: 'timeout' }), remaining);
    return () => clearTimeout(timer);
  }, [status]);

  // Receipts from this fan for this post. A receipt that pays the price means the post is paid.
  // Any other amount is reported as a mismatch, with the amount actually paid.
  const receiptQuery = useQuery({
    queryKey: ['velvet-unlock-receipt', post.address, user?.pubkey ?? ''],
    queryFn: async ({ signal }) => {
      if (!user) return { paid: false, receipts: [] as { paidMsat: number; createdAt: number }[] };
      const receipts = await nostr.query([{ kinds: [9735], '#a': [post.address], '#p': [post.event.pubkey], limit: 50 }], { signal });
      // A receipt only counts if it is signed by the author's own Lightning service pubkey.
      const serviceKey = await authorServicePubkey(nostr, post.event.pubkey, signal);
      if (!serviceKey) return { paid: false, receipts: [] };
      const options = {
        authorPubkey: post.event.pubkey,
        postId: post.id,
        priceSats: price,
        fanPubkey: user.pubkey,
        nostrServicePubkey: serviceKey,
      };
      const paid = receipts.some((receipt) => zapReceiptPaysPost(receipt, options));
      const others = receipts.flatMap((receipt) => {
        const paidMsat = receiptPaidMsat(receipt, options);
        return paidMsat === undefined ? [] : [{ paidMsat, createdAt: receipt.created_at }];
      });
      return { paid, receipts: others };
    },
    enabled: Boolean(user),
    staleTime: 5_000,
    refetchInterval: pending ? RECEIPT_POLL_MS : false,
  });

  const paid = receiptQuery.data?.paid === true;

  // A payment detected while waiting ends the attempt. Access arrives separately as a grant.
  useEffect(() => {
    if (paid) setStatus({ phase: 'idle' });
  }, [paid]);

  // While waiting, a non-matching receipt created after this attempt began is a mismatch.
  // Older receipts are ignored so a previous attempt can't fail a new one.
  useEffect(() => {
    if (status.phase !== 'pending') return;
    const startedSec = Math.floor(status.startedAt / 1000);
    const wrong = receiptQuery.data?.receipts.find(
      (r) => r.createdAt >= startedSec && r.paidMsat !== price * 1000,
    );
    if (wrong) setStatus({ phase: 'mismatch', paidMsat: wrong.paidMsat });
  }, [status, receiptQuery.data, price]);

  if (!user) {
    return <p className="velvet-unlock-hint">Log in to unlock this post.</p>;
  }

  // Starts a payment from the Unlock button. The invoice is created by UnlockPayment.
  const beginPending = () => setStatus({ phase: 'pending', startedAt: Date.now() });
  // "Try again" starts a payment and creates a new invoice straight away.
  const tryAgain = () => {
    beginPending();
    setAutoStart(true);
    setAttempt((n) => n + 1);
  };

  const showPayment = status.phase === 'idle' || status.phase === 'pending';

  return (
    <div className="velvet-unlock" role="status" aria-live="polite">
      {paid ? (
        <p className="velvet-unlock-hint">
          <Loader2 className="spin" size={13} /> Payment received. Waiting for access from the creator…
        </p>
      ) : (
        <>
          {status.phase === 'timeout' && (
            <div className="velvet-unlock-error">
              <p className="velvet-unlock-hint">
                No payment of exactly {price.toLocaleString()} sats was detected. Nothing was unlocked. If you paid, check that the amount was exactly {price.toLocaleString()} sats, then try again.
              </p>
              <Button variant="outline" size="sm" onClick={tryAgain}>Try again with a new invoice</Button>
            </div>
          )}
          {status.phase === 'mismatch' && (
            <div className="velvet-unlock-error">
              <p className="velvet-unlock-hint">
                You paid {Math.floor(status.paidMsat / 1000).toLocaleString()} sats, but this post costs exactly {price.toLocaleString()} sats. Nothing was unlocked.
              </p>
              <Button variant="outline" size="sm" onClick={tryAgain}>Try again with a new invoice</Button>
            </div>
          )}
          {showPayment && (
            <UnlockPayment
              key={attempt}
              target={targetEvent}
              price={price}
              autoStart={autoStart && attempt > 0}
              onStart={beginPending}
              onCancel={() => setStatus({ phase: 'idle' })}
              waiting={pending}
            />
          )}
        </>
      )}
    </div>
  );
}

/**
 * Pays the fixed post price as a zap. Unlike ZapDialog, there is no amount picker,
 * so the receipt always matches the price. The zap hook checks the invoice amount
 * before any wallet is used, and falls back to showing the invoice for manual payment.
 */
function UnlockPayment({
  target,
  price,
  autoStart,
  waiting,
  onStart,
  onCancel,
}: {
  target: NostrEvent;
  price: number;
  /** Create the invoice as soon as this mounts. Used by "Try again". */
  autoStart: boolean;
  /** A payment attempt is in progress. */
  waiting: boolean;
  onStart: () => void;
  onCancel: () => void;
}) {
  const { webln, activeNWC } = useWallet();
  const { zap, isZapping, invoice, setInvoice } = useZaps(target, webln, activeNWC);
  const [copied, setCopied] = useState(false);
  const [qrUrl, setQrUrl] = useState('');
  const startedRef = useRef(false);

  const pay = () => {
    onStart();
    void zap(price, `Velvet unlock`);
  };

  // "Try again" starts a new invoice on mount. The ref keeps StrictMode from creating two.
  useEffect(() => {
    if (!autoStart || startedRef.current) return;
    startedRef.current = true;
    onStart();
    void zap(price, `Velvet unlock`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart]);

  useEffect(() => {
    if (!invoice) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setQrUrl('');
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(invoice.toUpperCase(), { width: 240, margin: 1 })
      .then((url) => { if (!cancelled) setQrUrl(url); })
      .catch(() => { if (!cancelled) setQrUrl(''); });
    return () => { cancelled = true; };
  }, [invoice]);

  const copy = async () => {
    if (!invoice) return;
    await navigator.clipboard.writeText(invoice);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="velvet-unlock-pay">
      {!autoStart && (
        <Button className="velvet-unlock-button" onClick={pay} disabled={isZapping}>
          {isZapping ? <Loader2 className="spin" size={14} /> : <LockKeyhole size={14} />}
          {isZapping ? 'Creating invoice…' : `Unlock for ${price.toLocaleString()} sats`}
        </Button>
      )}
      {autoStart && isZapping && (
        <p className="velvet-unlock-hint"><Loader2 className="spin" size={13} /> Creating a new invoice for exactly {price.toLocaleString()} sats…</p>
      )}
      {invoice && (
        <div className="velvet-unlock-invoice">
          <p className="velvet-unlock-hint">Pay exactly {price.toLocaleString()} sats with any Lightning wallet. Access unlocks after the zap is confirmed. A plain payment without the zap will not unlock the post.</p>
          {qrUrl && <img src={qrUrl} alt="Lightning invoice QR code" className="velvet-unlock-qr" />}
          <div className="velvet-unlock-invoice-row">
            <code className="velvet-unlock-code">{invoice.slice(0, 24)}…</code>
            <Button variant="outline" size="sm" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy'}</Button>
            <Button variant="ghost" size="sm" onClick={() => { setInvoice(null); onCancel(); }}>Cancel</Button>
          </div>
        </div>
      )}
      {waiting && !invoice && !isZapping && (
        <p className="velvet-unlock-hint">Waiting for your payment of {price.toLocaleString()} sats to confirm…</p>
      )}
    </div>
  );
}

/**
 * Creator side: for each paid fan, publish a grant with the post's content key,
 * NIP-44 encrypted to that fan. Runs only in the owner's own client, which holds the vault.
 */
export function useGrantIssuer(pubkey: string | undefined, lockedPosts: VelvetPost[]) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const { mutateAsync: publish } = useNostrPublish();
  const issuedRef = useRef(new Set<string>());

  useEffect(() => {
    if (!pubkey || !user || user.pubkey !== pubkey || !user.signer.nip44 || lockedPosts.length === 0) return;
    let cancelled = false;

    const run = async () => {
      for (const post of lockedPosts) {
        if (cancelled) return;
        const [vault] = await nostr.query([{ kinds: [VELVET_VAULT_KIND], authors: [pubkey], '#d': [post.id], limit: 1 }]);
        if (!vault) continue;
        const keyBase64 = await openVault(user.signer, pubkey, vault.content);
        if (!keyBase64 || !keyFromBase64(keyBase64)) continue;

        // Find fans who have a valid receipt for this post, then grant each one once.
        const receipts = await nostr.query([{ kinds: [9735], '#a': [post.address], '#p': [pubkey], limit: 200 }]);
        // Only receipts signed by the author's own Lightning service count as payment.
        const serviceKey = await authorServicePubkey(nostr, pubkey);
        if (!serviceKey) continue;
        const fans = new Set<string>();
        for (const receipt of receipts) {
          const request = receipt.tags.find(([name]) => name === 'description')?.[1];
          if (!request) continue;
          let fan: string | undefined;
          try {
            fan = (JSON.parse(request) as NostrEvent).pubkey;
          } catch {
            continue;
          }
          if (!fan || fan === pubkey) continue;
          if (zapReceiptPaysPost(receipt, {
            authorPubkey: pubkey,
            postId: post.id,
            priceSats: post.priceSats ?? 0,
            fanPubkey: fan,
            nostrServicePubkey: serviceKey,
          })) fans.add(fan);
        }

        for (const fan of fans) {
          const grantKey = `${post.address}:${fan}`;
          if (issuedRef.current.has(grantKey)) continue;
          const existing = await nostr.query([{ kinds: [VELVET_GRANT_KIND], authors: [pubkey], '#p': [fan], '#a': [post.address], limit: 1 }]);
          if (existing.length > 0) {
            issuedRef.current.add(grantKey);
            continue;
          }
          const nip44 = user.signer.nip44;
          if (!nip44) return;
          const encrypted = await nip44.encrypt(fan, keyBase64);
          await publish({ kind: VELVET_GRANT_KIND, content: encrypted, tags: buildGrantTags({ postId: post.id, fanPubkey: fan, authorPubkey: pubkey }) });
          issuedRef.current.add(grantKey);
        }
      }
    };

    run().catch(() => {
      // Grant issuing is retried on the next render. Failures are not shown to the owner here.
    });
    return () => {
      cancelled = true;
    };
  }, [pubkey, user, lockedPosts, nostr, publish]);
}

/**
 * The Lightning service's Nostr pubkey, as advertised in the author's LNURL-pay response.
 * Receipts must be signed by this key to count as payment.
 */
export async function authorServicePubkey(nostr: ReturnType<typeof useNostr>['nostr'], authorPubkey: string, signal?: AbortSignal): Promise<string | undefined> {
  const [profile] = await nostr.query([{ kinds: [0], authors: [authorPubkey], limit: 1 }], { signal: signal ?? AbortSignal.timeout(5000) });
  if (!profile) return undefined;
  try {
    const metadata = JSON.parse(profile.content) as { lud16?: unknown; lud06?: unknown };
    const lud16 = typeof metadata.lud16 === 'string' ? metadata.lud16 : undefined;
    const lud06 = typeof metadata.lud06 === 'string' ? metadata.lud06 : undefined;
    if (!lud16 && !lud06) return undefined;
    const params = await resolveLnurlPay({ lud16, lud06 }, signal);
    return params.allowsNostr ? params.nostrPubkey : undefined;
  } catch (error) {
    // Logged, so a failed service-key lookup is visible rather than looking like "no payment".
    console.warn('Velvet: could not read the Lightning service key for', authorPubkey, error);
    return undefined;
  }
}
