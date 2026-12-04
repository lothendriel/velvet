import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { authorServicePubkey } from '@/components/VelvetUnlock';
import {
  VELVET_MESSAGE_PRICE_D,
  VELVET_MESSAGE_PRICE_KIND,
  VELVET_RECEIPT_TAG,
  buildMessagePriceTags,
  buildRumor,
  giftWrapMessage,
  otherParty,
  parseMessagePrice,
  receiptPaysMessageFee,
  unwrapMessage,
  type ChatRumor,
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
 * Decide which messages the signed-in user may see in a conversation.
 *
 * A fan message counts only when it names a receipt that really paid this creator's
 * message fee. A creator's reply counts only when the creator is the signed-in user,
 * or when the thread is with a fan who paid. The fan's own messages count as the sender's history.
 */
async function verifyMessages(
  nostr: ReturnType<typeof useNostr>['nostr'],
  me: string,
  rumors: ChatRumor[],
  signal: AbortSignal,
): Promise<ChatRumor[]> {
  // Messages the signed-in user sent are always kept: they are the sender's own history.
  const others = rumors.filter((rumor) => rumor.pubkey !== me);
  if (others.length === 0) return rumors;

  // Only a creator charges a fee. A fan's view has no price, so every incoming message is kept.
  const events = await nostr.query([{ kinds: [VELVET_MESSAGE_PRICE_KIND], authors: [me], '#d': [VELVET_MESSAGE_PRICE_D], limit: 1 }], { signal });
  const priceSats = parseMessagePrice(events[0], me);
  if (!priceSats) return rumors;

  // A creator who charges: each incoming message from a fan must name a receipt that paid this fee.
  const receipts = await nostr.query([{ kinds: [9735], '#p': [me], limit: 500 }], { signal });
  const receiptsById = new Map(receipts.map((receipt) => [receipt.id, receipt]));
  const service = await authorServicePubkey(nostr, me, signal);
  if (!service) return rumors.filter((rumor) => rumor.pubkey === me);

  const keep = new Set<string>();
  for (const rumor of others) {
    const receiptId = rumor.tags.find(([n]) => n === VELVET_RECEIPT_TAG)?.[1];
    const receipt = receiptId ? receiptsById.get(receiptId) : undefined;
    if (receipt && receiptPaysMessageFee(receipt, { creatorPubkey: me, fanPubkey: rumor.pubkey, priceSats, nostrServicePubkey: service })) {
      keep.add(rumor.id);
    }
  }
  return rumors.filter((rumor) => rumor.pubkey === me || keep.has(rumor.id));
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
      const verified = await verifyMessages(nostr, user.pubkey, rumors, signal);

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
    await nostr.event(toRecipient, { signal: AbortSignal.timeout(5000) });
    await nostr.event(toSelf, { signal: AbortSignal.timeout(5000) });
    await queryClient.invalidateQueries({ queryKey: ['velvet-inbox', user.pubkey] });
  };
}

