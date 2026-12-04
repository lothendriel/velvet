import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { authorServicePubkey } from '@/components/VelvetUnlock';
import { RECEIPT_RELAYS } from '@/lib/velvetPayment';
import {
  VELVET_MESSAGE_PRICE_D,
  VELVET_MESSAGE_PRICE_KIND,
  VELVET_RECEIPT_TAG,
  allocateMessages,
  buildMessagePriceTags,
  buildRumor,
  giftWrapMessage,
  messageFeeFan,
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

  const service = await authorServicePubkey(nostr, me, signal);
  if (!service) return rumors.filter((rumor) => rumor.pubkey === me);

  // Every block receipt sent to this creator, from any fan.
  const receipts = await nostr.group(RECEIPT_RELAYS).query([{ kinds: [9735], '#p': [me], limit: 500 }], { signal });
  const blocksByFan = new Map<string, PaidBlock[]>();
  for (const receipt of receipts) {
    const fan = messageFeeFan(receipt, { creatorPubkey: me, priceSats, nostrServicePubkey: service });
    if (!fan) continue;
    blocksByFan.set(fan, [...(blocksByFan.get(fan) ?? []), { id: receipt.id, startedAt: receipt.created_at }]);
  }

  // Group the fan messages per fan, then keep only the ones each fan's blocks cover.
  const allowed = new Set<string>();
  const fanMessages = new Map<string, ChatRumor[]>();
  for (const rumor of rumors) {
    if (rumor.pubkey === me) continue;
    fanMessages.set(rumor.pubkey, [...(fanMessages.get(rumor.pubkey) ?? []), rumor]);
  }
  for (const [fan, messages] of fanMessages) {
    const result = allocateMessages(
      messages.map((rumor) => ({ id: rumor.id, createdAt: rumor.created_at })),
      blocksByFan.get(fan) ?? [],
      now,
    );
    for (const id of result.allowed) allowed.add(id);
  }

  return rumors.filter((rumor) => rumor.pubkey === me || allowed.has(rumor.id));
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
      const service = await authorServicePubkey(nostr, creatorPubkey, signal);
      if (!service) return undefined;
      const receipts = await nostr.group(RECEIPT_RELAYS).query([{ kinds: [9735], '#p': [creatorPubkey], limit: 500 }], { signal });
      const blocks: PaidBlock[] = receipts
        .filter((receipt) => messageFeeFan(receipt, { creatorPubkey, priceSats, nostrServicePubkey: service }) === fanPubkey)
        .map((receipt) => ({ id: receipt.id, startedAt: receipt.created_at }));

      // The fan's own sent messages: wrapped to themselves, so they are in their inbox.
      const wraps = await nostr.query([{ kinds: [1059], '#p': [fanPubkey], limit: 500 }], { signal });
      const sent: ChatRumor[] = [];
      for (const wrap of wraps) {
        const rumor = await unwrapMessage(user.signer, wrap);
        if (rumor && rumor.pubkey === fanPubkey && otherParty(rumor, fanPubkey) === creatorPubkey) sent.push(rumor);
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
  return async (recipient: string, content: string, receiptId?: string) => {
    if (!user?.signer.nip44) throw new Error('Log in with a signer that supports NIP-44 to send messages.');
    const rumor = buildRumor({ senderPubkey: user.pubkey, recipientPubkey: recipient, content, receiptId });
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

