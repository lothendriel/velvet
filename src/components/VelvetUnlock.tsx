import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';
import { LockKeyhole, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ZapDialog } from '@/components/ZapDialog';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { useAuthor } from '@/hooks/useAuthor';
import { resolveLnurlPay } from '@/lib/lnurlPay';
import { openVault, VELVET_VAULT_KIND, type VelvetPost } from '@/lib/velvetPosts';
import { VELVET_GRANT_KIND, buildGrantTags, zapReceiptPaysPost } from '@/lib/velvetUnlock';
import { keyFromBase64 } from '@/lib/velvetCrypto';

/**
 * Fan side: pay for a locked post with a zap, then wait for the receipt.
 *
 * The receipt only proves payment. The content key arrives separately as a grant
 * from the creator's client (see useGrantIssuer). Until that grant arrives, the
 * body stays hidden.
 */
export function UnlockButton({ post }: { post: VelvetPost }) {
  const { user } = useCurrentUser();
  const [waiting, setWaiting] = useState(false);
  const queryClient = useQueryClient();
  const { nostr } = useNostr();

  const targetEvent: NostrEvent = post.event;
  const price = post.priceSats ?? 0;

  // Poll for the grant and receipt while waiting, so the post opens as soon as the creator's client grants access.
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      void queryClient.invalidateQueries({ queryKey: ['velvet-creator-posts', post.event.pubkey] });
      void queryClient.invalidateQueries({ queryKey: ['velvet-home-feed'] });
    }, 8000);
    return () => clearInterval(timer);
  }, [waiting, post.event.pubkey, queryClient]);

  // Check whether a valid receipt already exists, so a fan who paid earlier isn't asked again.
  const receiptQuery = useQuery({
    queryKey: ['velvet-unlock-receipt', post.address, user?.pubkey ?? ''],
    queryFn: async ({ signal }) => {
      if (!user) return false;
      const receipts = await nostr.query([{ kinds: [9735], '#a': [post.address], '#p': [post.event.pubkey], limit: 50 }], { signal });
      // A receipt only counts if it is signed by the author's own Lightning service pubkey.
      const serviceKey = await authorServicePubkey(nostr, post.event.pubkey, signal);
      if (!serviceKey) return false;
      return receipts.some((receipt) => zapReceiptPaysPost(receipt, {
        authorPubkey: post.event.pubkey,
        postId: post.id,
        priceSats: price,
        fanPubkey: user.pubkey,
        nostrServicePubkey: serviceKey,
      }));
    },
    enabled: Boolean(user),
    staleTime: 15_000,
  });

  if (!user) {
    return <p className="velvet-unlock-hint">Log in to unlock this post.</p>;
  }

  const paid = receiptQuery.data === true;

  return (
    <div className="velvet-unlock">
      {paid ? (
        <p className="velvet-unlock-hint">
          <Loader2 className="spin" size={13} /> Payment received. Waiting for access from the creator…
        </p>
      ) : (
        <ZapDialog target={targetEvent}>
          <Button className="velvet-unlock-button" onClick={() => setWaiting(true)}>
            <LockKeyhole size={14} /> Unlock for {price.toLocaleString()} sats
          </Button>
        </ZapDialog>
      )}
      {waiting && !paid && <p className="velvet-unlock-hint">Waiting for your payment to confirm…</p>}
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
            nostrServicePubkey: receipt.pubkey,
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
async function authorServicePubkey(nostr: ReturnType<typeof useNostr>['nostr'], authorPubkey: string, signal: AbortSignal): Promise<string | undefined> {
  const [profile] = await nostr.query([{ kinds: [0], authors: [authorPubkey], limit: 1 }], { signal });
  if (!profile) return undefined;
  try {
    const metadata = JSON.parse(profile.content) as { lud16?: unknown; lud06?: unknown };
    const lud16 = typeof metadata.lud16 === 'string' ? metadata.lud16 : undefined;
    const lud06 = typeof metadata.lud06 === 'string' ? metadata.lud06 : undefined;
    if (!lud16 && !lud06) return undefined;
    const params = await resolveLnurlPay({ lud16, lud06 }, signal);
    return params.allowsNostr ? params.nostrPubkey : undefined;
  } catch {
    return undefined;
  }
}
