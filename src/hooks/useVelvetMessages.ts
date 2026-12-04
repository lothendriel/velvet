import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { decodeBolt11, invoiceCommitsTo } from '@/lib/bolt11';
import { resolveLnurlPay } from '@/lib/lnurlPay';
import { fetchCreatorLightning, invoiceSettled } from '@/lib/velvetPayment';
import { VELVET_INVOICE_TAG, VELVET_VERIFY_TAG, pinnedVerifyUrl } from '@/lib/velvetMessages';
import {
  VELVET_MESSAGE_PRICE_D,
  VELVET_MESSAGE_PRICE_KIND,
  allocateMessages,
  blockFromProof,
  buildMessagePriceTags,
  buildRumor,
  giftWrapMessage,
  otherParty,
  parseMessagePrice,
  unwrapMessage,
  type ChatRumor,
  type PaidBlock,
} from '@/lib/velvetMessages';

/** A creator's message price, in sats. undefined means messages are free or unset. */
export function useMessagePrice(creatorPubkey: string | undefined) {
  const { nostr } = useNostr();
  return useQuery({
    queryKey: ['velvet-message-price', creatorPubkey ?? ''],
    queryFn: async ({ signal }) => {
      if (!creatorPubkey) return undefined;
      const events = await nostr.query([{
        kinds: [VELVET_MESSAGE_PRICE_KIND], authors: [creatorPubkey], '#d': [VELVET_MESSAGE_PRICE_D], limit: 1,
      }], { signal });
      return parseMessagePrice(events[0], creatorPubkey);
    },
    enabled: Boolean(creatorPubkey),
    staleTime: 60_000,
  });
}

/** The creator sets or changes their own message price. Publishes a kind 30078 event. */
export function useSetMessagePrice(creatorPubkey: string) {
  const { mutateAsync } = useNostrPublish();
  const queryClient = useQueryClient();
  return async (priceSats: number) => {
    await mutateAsync({ kind: VELVET_MESSAGE_PRICE_KIND, content: '', tags: buildMessagePriceTags(priceSats) });
    await queryClient.invalidateQueries({ queryKey: ['velvet-message-price', creatorPubkey] });
  };
}

/**
 * Decide which messages the signed-in user may see.
 *
 * Only the creator applies the block rule. A fan's view has no price, so it keeps every message.
 * For a creator with a price, each fan's messages are allowed only if covered by that fan's paid
 * blocks (allocateMessages). The creator's own replies are always kept and never count.
 */
async function verifyMessages(
  nostr: ReturnType<typeof useNostr>['nostr'],
  me: string,
  rumors: ChatRumor[],
  signal: AbortSignal,
  now: number,
): Promise<ChatRumor[]> {
  const events = await nostr.query([{ kinds: [VELVET_MESSAGE_PRICE_KIND], authors: [me], '#d': [VELVET_MESSAGE_PRICE_D], limit: 1 }], { signal });
  const priceSats = parseMessagePrice(events[0], me);
  if (!priceSats) return rumors;

  // Group the fan messages per fan. Creator replies are always kept and never count.
  const fanMessages = new Map<string, ChatRumor[]>();
  for (const rumor of rumors) {
    if (rumor.pubkey === me) continue;
    fanMessages.set(rumor.pubkey, [...(fanMessages.get(rumor.pubkey) ?? []), rumor]);
  }

  // Each fan's blocks come from the proofs in their own messages, not from relay receipts.
  // A block counts once, keyed by its payment hash, and only when its proof checks out.
  const allowed = new Set<string>();
  const blockChecker = await makeBlockChecker(nostr, me, priceSats, signal);
  for (const messages of fanMessages.values()) {
    const blocks: PaidBlock[] = [];
    const seen = new Set<string>();
    for (const rumor of messages) {
      const block = await blockChecker(rumor);
      if (!block || seen.has(block.key)) continue;
      seen.add(block.key);
      blocks.push({ id: block.key, startedAt: block.startedAt });
    }
    const result = allocateMessages(
      messages.map((rumor) => ({ id: rumor.id, createdAt: rumor.created_at })),
      blocks,
      now,
    );
    for (const id of result.allowed) allowed.add(id);
  }

  return rumors.filter((rumor) => rumor.pubkey === me || allowed.has(rumor.id));
}

/**
 * Build the check that decides whether a message's proof opens a block for this creator.
 * The creator's LNURL metadata is fetched once, because the invoice's description hash must match it.
 * A proof must satisfy blockFromProof (amount, hash, preimage) and the description-hash binding.
 */
async function makeBlockChecker(
  nostr: ReturnType<typeof useNostr>['nostr'],
  creator: string,
  priceSats: number,
  signal: AbortSignal,
): Promise<(rumor: ChatRumor) => Promise<{ key: string; startedAt: number } | undefined>> {
  let metadata: string | undefined;
  let callback: string | undefined;
  try {
    const lightning = await fetchCreatorLightning(nostr, creator, signal);
    const params = await resolveLnurlPay(lightning, signal);
    metadata = params.metadata;
    callback = params.callback;
  } catch {
    metadata = undefined;
  }
  // Settled results are cached per payment hash for this session, so each invoice is checked once.
  const settledCache = new Map<string, Promise<boolean>>();
  return async (rumor) => {
    if (!metadata || !callback) return undefined;
    const proof = blockFromProof(rumor, { priceSats }, decodeBolt11);
    if (!proof) return undefined;
    // A malformed invoice must reject this one message, not abort the whole inbox.
    try {
      const decoded = decodeBolt11(rumor.tags.find(([n]) => n === VELVET_INVOICE_TAG)?.[1] ?? '');
      // The invoice must be bound to this creator's Lightning address metadata.
      if (!decoded.descriptionHash || !invoiceCommitsTo(decoded, [metadata])) return undefined;
    } catch {
      return undefined;
    }
    // The payment must be settled according to the creator's own Lightning service. The verify URL
    // comes from the fan, so it is only used when it is pinned to the creator's LNURL host.
    const verifyUrl = pinnedVerifyUrl(rumor.tags.find(([n]) => n === VELVET_VERIFY_TAG)?.[1], callback);
    if (!verifyUrl) return undefined;
    let settled = settledCache.get(proof.key);
    if (!settled) {
      settled = invoiceSettled(verifyUrl);
      settledCache.set(proof.key, settled);
    }
    if (!(await settled)) return undefined;
    return proof;
  };
}

/** Storage key for the last known block state of one fan with one creator at one price. */
function blockCacheKey(creatorPubkey: string, fanPubkey: string, priceSats: number | undefined): string {
  return `velvet:fan-block:${creatorPubkey}:${fanPubkey}:${priceSats ?? 0}`;
}

interface CachedBlock {
  remaining: number;
  expiresAt: number;
  savedAt: number;
}

/**
 * The last known block state, for display only. It shows the right label while the live check runs.
 * It is never used to decide whether a send is free: the send path always waits for the live check.
 * An expired or missing entry is ignored.
 */
function readCachedBlock(creatorPubkey: string, fanPubkey: string, priceSats: number | undefined): { active?: { remaining: number; expiresAt: number } } | undefined {
  if (!priceSats || !creatorPubkey || !fanPubkey) return undefined;
  try {
    const raw = localStorage.getItem(blockCacheKey(creatorPubkey, fanPubkey, priceSats));
    if (!raw) return undefined;
    const cached = JSON.parse(raw) as CachedBlock;
    if (typeof cached.remaining !== 'number' || typeof cached.expiresAt !== 'number') return undefined;
    if (cached.expiresAt <= Math.floor(Date.now() / 1000)) return undefined;
    return { active: { remaining: cached.remaining, expiresAt: cached.expiresAt } };
  } catch {
    return undefined;
  }
}

function readCachedBlockTime(creatorPubkey: string, fanPubkey: string, priceSats: number | undefined): number | undefined {
  if (!priceSats || !creatorPubkey || !fanPubkey) return undefined;
  try {
    const raw = localStorage.getItem(blockCacheKey(creatorPubkey, fanPubkey, priceSats));
    if (!raw) return undefined;
    return (JSON.parse(raw) as CachedBlock).savedAt;
  } catch {
    return undefined;
  }
}

function writeCachedBlock(creatorPubkey: string, fanPubkey: string, priceSats: number | undefined, result: { active?: { remaining: number; expiresAt: number } }): void {
  if (!priceSats) return;
  try {
    const key = blockCacheKey(creatorPubkey, fanPubkey, priceSats);
    if (!result.active) {
      localStorage.removeItem(key);
      return;
    }
    const entry: CachedBlock = { remaining: result.active.remaining, expiresAt: result.active.expiresAt, savedAt: Date.now() };
    localStorage.setItem(key, JSON.stringify(entry));
  } catch {
    // Storage can be unavailable (private mode, full). The live check still works without it.
  }
}

/**
 * The fan's own view of their paid block with a creator: how many messages remain in the active block.
 * Uses the same allocation rule as the creator's inbox, applied to the fan's sent messages.
 */
export function useFanBlock(creatorPubkey: string, fanPubkey: string, priceSats: number | undefined) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  return useQuery({
    queryKey: ['velvet-fan-block', creatorPubkey, fanPubkey, priceSats ?? 0],
    // Start from the last known state, so a page reload does not flash the pay button before the check finishes.
    initialData: () => readCachedBlock(creatorPubkey, fanPubkey, priceSats),
    initialDataUpdatedAt: () => readCachedBlockTime(creatorPubkey, fanPubkey, priceSats),
    queryFn: async ({ signal }) => {
      if (!priceSats || !user?.signer.nip44) return undefined;

      // The fan's own sent messages: wrapped to themselves, so they are in their inbox.
      const wraps = await nostr.query([{ kinds: [1059], '#p': [fanPubkey], limit: 500 }], { signal });
      const sent: ChatRumor[] = [];
      for (const wrap of wraps) {
        const rumor = await unwrapMessage(user.signer, wrap);
        if (rumor && rumor.pubkey === fanPubkey && otherParty(rumor, fanPubkey) === creatorPubkey) sent.push(rumor);
      }

      // Count blocks the same way the creator does: the same proof check, each payment counted once.
      const checker = await makeBlockChecker(nostr, creatorPubkey, priceSats, signal);
      const blocks: PaidBlock[] = [];
      const seen = new Set<string>();
      for (const rumor of sent) {
        const block = await checker(rumor);
        if (!block || seen.has(block.key)) continue;
        seen.add(block.key);
        blocks.push({ id: block.key, startedAt: block.startedAt });
      }
      const result = allocateMessages(
        sent.map((rumor) => ({ id: rumor.id, createdAt: rumor.created_at })),
        blocks,
        Math.floor(Date.now() / 1000),
      );
      writeCachedBlock(creatorPubkey, fanPubkey, priceSats, result);
      return result;
    },
    enabled: Boolean(creatorPubkey && fanPubkey && priceSats && user?.signer.nip44),
    staleTime: 10_000,
  });
}

/** One conversation: the other party and its messages, oldest first. */
export interface Thread {
  peer: string;
  messages: ChatRumor[];
}

/**
 * The signed-in user's private inbox. Reads gift wraps addressed to the user, plus the
 * copies they sent, and groups them into conversations with a verified history only.
 */
export function useVelvetInbox() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  return useQuery({
    queryKey: ['velvet-inbox', user?.pubkey ?? ''],
    queryFn: async ({ signal }): Promise<Thread[]> => {
      if (!user?.signer.nip44) return [];
      // Gift wraps addressed to the user: incoming messages.
      const incoming = await nostr.query([{ kinds: [1059], '#p': [user.pubkey], limit: 200 }], { signal });
      // Our own copies of sent messages are wrapped to ourselves, so they also carry our pubkey in #p.
      const rumors: ChatRumor[] = [];
      for (const wrap of incoming) {
        const rumor = await unwrapMessage(user.signer, wrap);
        if (rumor) rumors.push(rumor);
      }
      const verified = await verifyMessages(nostr, user.pubkey, rumors, signal, Math.floor(Date.now() / 1000));

      const byPeer = new Map<string, ChatRumor[]>();
      for (const rumor of verified) {
        const peer = otherParty(rumor, user.pubkey);
        byPeer.set(peer, [...(byPeer.get(peer) ?? []), rumor]);
      }
      return Array.from(byPeer, ([peer, messages]) => ({
        peer,
        messages: messages.sort((a, b) => a.created_at - b.created_at),
      })).sort((a, b) => (b.messages.at(-1)?.created_at ?? 0) - (a.messages.at(-1)?.created_at ?? 0));
    },
    enabled: Boolean(user),
    staleTime: 15_000,
  });
}

/**
 * Send a message to a peer. A fan's first message names the receipt that paid for it.
 * A creator's reply names no receipt, because the fan already paid to open the thread.
 */
export function useSendMessage() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const queryClient = useQueryClient();
  return async (recipient: string, content: string, proof?: { invoice: string; paymentHash: string; preimage: string; verifyUrl: string }) => {
    if (!user?.signer.nip44) throw new Error('Log in with a signer that supports NIP-44 to send messages.');
    // A payment proof is attached only to the first message of a newly paid block.
    const rumor = buildRumor({ senderPubkey: user.pubkey, recipientPubkey: recipient, content, proof });
    // Send to the recipient, and keep a copy wrapped to ourselves so our own history shows it.
    const toRecipient = await giftWrapMessage(user.signer, recipient, rumor);
    const toSelf = await giftWrapMessage(user.signer, user.pubkey, rumor);
    // The recipient's copy is what matters. If it fails, the message did not send and the error is real.
    await nostr.event(toRecipient, { signal: AbortSignal.timeout(8000) });
    // The sender's copy only keeps history. A failure here must not look like a failed send.
    await nostr.event(toSelf, { signal: AbortSignal.timeout(8000) }).catch(() => undefined);
    await queryClient.invalidateQueries({ queryKey: ['velvet-inbox', user.pubkey] });
  };
}

