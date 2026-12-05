import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useApprovedCreators } from '@/hooks/useApprovedCreators';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { decodeBolt11, invoiceCommitsTo } from '@/lib/bolt11';
import { resolveLnurlPay } from '@/lib/lnurlPay';
import { fetchCreatorLightning } from '@/lib/velvetPayment';
import { VELVET_INVOICE_TAG } from '@/lib/velvetMessages';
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

/**
 * A creator's message price, in sats. undefined means messages are free or unset.
 * Only a moderator-approved creator can charge. A creator who has opted out is treated as unpriced,
 * so fans are not charged, even if an old price event is still on the relays.
 */
export function useMessagePrice(creatorPubkey: string | undefined) {
  const { nostr } = useNostr();
  const approved = useApprovedCreators();
  const isApproved = Boolean(creatorPubkey && approved.data?.has(creatorPubkey));
  const priceQuery = useQuery({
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
  // Wait for the approval list before deciding, so an approved creator is never shown as free while it loads.
  if (approved.isSuccess && !isApproved) {
    return { ...priceQuery, data: undefined, isSuccess: true, isPending: false } as typeof priceQuery;
  }
  return priceQuery;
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
  priceEvents?: NostrEvent[],
): Promise<{ visible: ChatRumor[]; unverified: number }> {
  // The price can be read while the messages load. Only fetch it here if the caller did not start it.
  const events = priceEvents ?? await nostr.query([{ kinds: [VELVET_MESSAGE_PRICE_KIND], authors: [me], '#d': [VELVET_MESSAGE_PRICE_D], limit: 1 }], { signal });
  const priceSats = parseMessagePrice(events[0], me);
  if (!priceSats) return { visible: rumors, unverified: 0 };

  // Group the fan messages per fan. Creator replies are always kept and never count.
  const fanMessages = new Map<string, ChatRumor[]>();
  for (const rumor of rumors) {
    if (rumor.pubkey === me) continue;
    fanMessages.set(rumor.pubkey, [...(fanMessages.get(rumor.pubkey) ?? []), rumor]);
  }

  // Each fan's blocks come from the proofs in their own messages, not from relay receipts.
  // A block counts once, keyed by its payment hash, and only when its proof checks out.
  // A message whose check could not complete is not shown, and is counted so the inbox can say so.
  const allowed = new Set<string>();
  let unverified = 0;
  const blockChecker = await makeBlockChecker(nostr, me, priceSats, signal);
  for (const messages of fanMessages.values()) {
    const blocks: PaidBlock[] = [];
    const seen = new Set<string>();
    for (const rumor of messages) {
      const result = await blockChecker.check(rumor);
      if (result === 'unknown') unverified++;
      if (typeof result === 'string' || seen.has(result.key)) continue;
      seen.add(result.key);
      blocks.push({ id: result.key, startedAt: result.startedAt });
    }
    const allocation = allocateMessages(
      messages.map((rumor) => ({ id: rumor.id, createdAt: rumor.created_at })),
      blocks,
      now,
    );
    for (const id of allocation.allowed) allowed.add(id);
  }

  return {
    visible: rumors.filter((rumor) => rumor.pubkey === me || allowed.has(rumor.id)),
    unverified,
  };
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
): Promise<BlockChecker> {
  let metadata: string | undefined;
  try {
    const lightning = await fetchCreatorLightning(nostr, creator, signal);
    const params = await resolveLnurlPay(lightning, signal);
    metadata = params.metadata;
  } catch {
    // The creator's Lightning details could not be read right now. That is unknown, not unpaid.
    return { check: async () => 'unknown' };
  }
  return {
    check: async (rumor) => {
      const proof = blockFromProof(rumor, { priceSats }, decodeBolt11);
      if (!proof) return 'rejected';
      // A malformed invoice must reject this one message, not abort the whole inbox.
      try {
        const decoded = decodeBolt11(rumor.tags.find(([n]) => n === VELVET_INVOICE_TAG)?.[1] ?? '');
        // The invoice must be bound to this creator's Lightning address metadata.
        if (!decoded.descriptionHash || !invoiceCommitsTo(decoded, [metadata])) return 'rejected';
      } catch {
        return 'rejected';
      }
      return proof;
    },
  };
}

/** Gift wraps per page when paging through the relay. */
const WRAP_PAGE = 200;
/** Most pages read in one refresh, so a relay that keeps returning data cannot stall the page. */
const WRAP_MAX_PAGES = 10;
/** How many gift wraps are decrypted at once. Each wrap is independent, so they can run in parallel. */
const DECRYPT_BATCH = 20;

/**
 * Read every gift wrap addressed to a pubkey, one page at a time, newest first. Wrap timestamps are
 * randomized into the past (NIP-59), so the newest page is not the newest messages. Paging walks back
 * until a page comes back short. The page cap bounds the work.
 */
async function queryAllWraps(
  nostr: ReturnType<typeof useNostr>['nostr'],
  pubkey: string,
  signal: AbortSignal,
): Promise<NostrEvent[]> {
  const seen = new Map<string, NostrEvent>();
  let until: number | undefined;
  for (let page = 0; page < WRAP_MAX_PAGES; page++) {
    const batch = await nostr.query([{ kinds: [1059], '#p': [pubkey], limit: WRAP_PAGE, ...(until !== undefined ? { until } : {}) }], { signal });
    for (const wrap of batch) seen.set(wrap.id, wrap);
    if (batch.length < WRAP_PAGE) break;
    // `until` is inclusive. Step below the oldest timestamp in this page, so the next page starts
    // strictly older and no wrap is read twice or skipped at a page boundary.
    const oldest = Math.min(...batch.map((wrap) => wrap.created_at));
    if (until !== undefined && oldest >= until) break;
    until = oldest - 1;
  }
  return [...seen.values()];
}

/** Result of checking one message's proof: a paid block, not paid, or a check that could not complete. */
type BlockResult = { key: string; startedAt: number } | 'rejected' | 'unknown';

interface BlockChecker {
  check(rumor: ChatRumor): Promise<BlockResult>;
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
      const wraps = await queryAllWraps(nostr, fanPubkey, signal);
      const sent: ChatRumor[] = [];
      for (const wrap of wraps) {
        const rumor = await unwrapMessage(user.signer, wrap);
        if (rumor && rumor.pubkey === fanPubkey && otherParty(rumor, fanPubkey) === creatorPubkey) sent.push(rumor);
      }

      // Count blocks the same way the creator does: the same proof check, each payment counted once.
      const checker = await makeBlockChecker(nostr, creatorPubkey, priceSats, signal);
      const blocks: PaidBlock[] = [];
      const seen = new Set<string>();
      let unknown = 0;
      for (const rumor of sent) {
        const block = await checker.check(rumor);
        if (block === 'unknown') unknown++;
        if (typeof block === 'string' || seen.has(block.key)) continue;
        seen.add(block.key);
        blocks.push({ id: block.key, startedAt: block.startedAt });
      }
      const result = allocateMessages(
        sent.map((rumor) => ({ id: rumor.id, createdAt: rumor.created_at })),
        blocks,
        Math.floor(Date.now() / 1000),
      );
      // If any block could not be checked, keep the last known state instead of overwriting it with a guess.
      // Otherwise a brief outage would show a paid fan as having no block.
      if (unknown === 0) writeCachedBlock(creatorPubkey, fanPubkey, priceSats, result);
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
    queryFn: async ({ signal }): Promise<{ threads: Thread[]; unverified: number }> => {
      if (!user?.signer.nip44) return { threads: [], unverified: 0 };
      // Gift wraps addressed to the user: incoming messages. Paged, so a busy inbox is not cut off.
      // Our own copies of sent messages are wrapped to ourselves, so they also carry our pubkey in #p.
      // The wraps and the creator's price are independent, so they load at the same time.
      const [incoming, priceEvents] = await Promise.all([
        queryAllWraps(nostr, user.pubkey, signal),
        nostr.query([{ kinds: [VELVET_MESSAGE_PRICE_KIND], authors: [user.pubkey], '#d': [VELVET_MESSAGE_PRICE_D], limit: 1 }], { signal }),
      ]);
      // Decrypt in parallel batches. Each wrap is independent, so one slow decrypt no longer waits for the rest.
      const rumors: ChatRumor[] = [];
      for (let start = 0; start < incoming.length; start += DECRYPT_BATCH) {
        const batch = incoming.slice(start, start + DECRYPT_BATCH);
        const results = await Promise.all(batch.map((wrap) => unwrapMessage(user.signer, wrap)));
        for (const rumor of results) if (rumor) rumors.push(rumor);
      }
      const { visible: verified, unverified } = await verifyMessages(nostr, user.pubkey, rumors, signal, Math.floor(Date.now() / 1000), priceEvents);

      const byPeer = new Map<string, ChatRumor[]>();
      for (const rumor of verified) {
        const peer = otherParty(rumor, user.pubkey);
        byPeer.set(peer, [...(byPeer.get(peer) ?? []), rumor]);
      }
      const threads = Array.from(byPeer, ([peer, messages]) => ({
        peer,
        messages: messages.sort((a, b) => a.created_at - b.created_at),
      })).sort((a, b) => (b.messages.at(-1)?.created_at ?? 0) - (a.messages.at(-1)?.created_at ?? 0));
      const result = { threads, unverified };
      writeInboxCache(user.pubkey, result);
      return result;
    },
    enabled: Boolean(user),
    staleTime: 15_000,
    // Show the last saved inbox straight away, so the page is not blank while the relays answer.
    initialData: () => (user ? readInboxCache(user.pubkey) : undefined),
    initialDataUpdatedAt: () => (user ? readInboxCacheTime(user.pubkey) : undefined),
  });
}

/** Inbox results saved on this device for fast display. The live query still runs and replaces them. */
interface InboxCache {
  savedAt: number;
  threads: Thread[];
  unverified: number;
}

function inboxCacheKey(pubkey: string): string {
  return `velvet-inbox-cache:${pubkey}`;
}

function readInboxCache(pubkey: string): { threads: Thread[]; unverified: number } | undefined {
  try {
    const raw = localStorage.getItem(inboxCacheKey(pubkey));
    if (!raw) return undefined;
    const cached = JSON.parse(raw) as InboxCache;
    if (!Array.isArray(cached.threads)) return undefined;
    return { threads: cached.threads, unverified: cached.unverified ?? 0 };
  } catch {
    return undefined;
  }
}

function readInboxCacheTime(pubkey: string): number | undefined {
  try {
    const raw = localStorage.getItem(inboxCacheKey(pubkey));
    if (!raw) return undefined;
    return (JSON.parse(raw) as InboxCache).savedAt;
  } catch {
    return undefined;
  }
}

function writeInboxCache(pubkey: string, result: { threads: Thread[]; unverified: number }): void {
  try {
    const entry: InboxCache = { savedAt: Date.now(), threads: result.threads, unverified: result.unverified };
    localStorage.setItem(inboxCacheKey(pubkey), JSON.stringify(entry));
  } catch {
    // Storage can be full or unavailable. The inbox still works without the cache.
  }
}

/**
 * Send a message to a peer. A fan's first message names the receipt that paid for it.
 * A creator's reply names no receipt, because the fan already paid to open the thread.
 */
export function useSendMessage() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const queryClient = useQueryClient();
  return async (recipient: string, content: string, proof?: { invoice: string; paymentHash: string; preimage: string }) => {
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

