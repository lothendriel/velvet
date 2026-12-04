import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { invoiceSettled } from '@/lib/velvetPayment';
import { decodeBolt11 } from '@/lib/bolt11';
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
  // A block counts once, keyed by its payment hash, and only when the invoice is settled.
  const allowed = new Set<string>();
  for (const messages of fanMessages.values()) {
    const blocks: PaidBlock[] = [];
    const seen = new Set<string>();
    for (const rumor of messages) {
      const proof = blockFromProof(rumor, { priceSats }, decodeBolt11);
      if (!proof || seen.has(proof.key)) continue;
      if (!proof.verifyUrl) continue;
      const settled = await invoiceSettledCached(proof.verifyUrl, proof.key).catch(() => false);
      if (!settled) continue;
      seen.add(proof.key);
      blocks.push({ id: proof.key, startedAt: proof.startedAt });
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

/** Settlement results by payment hash. A settled invoice stays settled, so it is cached for the session. */
const settledCache = new Map<string, Promise<boolean>>();

function invoiceSettledCached(verifyUrl: string, paymentHash: string): Promise<boolean> {
  let result = settledCache.get(paymentHash);
  if (!result) {
    result = invoiceSettled(verifyUrl);
    settledCache.set(paymentHash, result);
  }
  return result;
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
    queryFn: async ({ signal }) => {
      if (!priceSats || !user?.signer.nip44) return undefined;

      // The fan's own sent messages: wrapped to themselves, so they are in their inbox.
      const wraps = await nostr.query([{ kinds: [1059], '#p': [fanPubkey], limit: 500 }], { signal });
      const sent: ChatRumor[] = [];
      for (const wrap of wraps) {
        const rumor = await unwrapMessage(user.signer, wrap);
        if (rumor && rumor.pubkey === fanPubkey && otherParty(rumor, fanPubkey) === creatorPubkey) sent.push(rumor);
      }

      // Count blocks the same way the creator does: from the proofs in the messages, each settled once.
      const blocks: PaidBlock[] = [];
      const seen = new Set<string>();
      for (const rumor of sent) {
        const proof = blockFromProof(rumor, { priceSats }, decodeBolt11);
        if (!proof || seen.has(proof.key) || !proof.verifyUrl) continue;
        const settled = await invoiceSettledCached(proof.verifyUrl, proof.key).catch(() => false);
        if (!settled) continue;
        seen.add(proof.key);
        blocks.push({ id: proof.key, startedAt: proof.startedAt });
      }
      return allocateMessages(
        sent.map((rumor) => ({ id: rumor.id, createdAt: rumor.created_at })),
        blocks,
        Math.floor(Date.now() / 1000),
      );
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
  return async (recipient: string, content: string, proof?: { invoice: string; paymentHash: string; verifyUrl?: string }) => {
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

