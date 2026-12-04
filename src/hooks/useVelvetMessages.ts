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
 * Whether the signed-in fan has paid the creator's message fee. Checks for a receipt
 * signed by the creator's Lightning service with the message purpose tag.
 */
export function useMessageAccess(creatorPubkey: string | undefined, priceSats: number | undefined) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const fan = user?.pubkey ?? '';
  return useQuery({
    queryKey: ['velvet-message-access', creatorPubkey ?? '', fan, priceSats ?? 0],
    queryFn: async ({ signal }) => {
      if (!creatorPubkey || !priceSats) return { paid: true, receiptId: undefined as string | undefined };
      const receipts = await nostr.query([{ kinds: [9735], '#p': [creatorPubkey], limit: 100 }], { signal });
      const serviceKey = await authorServicePubkey(nostr, creatorPubkey, signal);
      if (!serviceKey) return { paid: false, receiptId: undefined };
      const receipt = receipts.find((r) => receiptPaysMessageFee(r, { creatorPubkey, fanPubkey: fan, priceSats, nostrServicePubkey: serviceKey }));
      return { paid: Boolean(receipt), receiptId: receipt?.id };
    },
    enabled: Boolean(creatorPubkey && fan && priceSats),
    staleTime: 10_000,
  });
}

/**
 * Keep only messages a fan paid for. A message from someone else to the signed-in user
 * must name a receipt that is a valid message-fee payment to this user. Messages the user sent
 * are kept regardless, because the user is the sender.
 */
async function verifyPaidMessages(
  nostr: ReturnType<typeof useNostr>['nostr'],
  me: string,
  rumors: ChatRumor[],
  signal: AbortSignal,
): Promise<ChatRumor[]> {
  const incoming = rumors.filter((rumor) => rumor.pubkey !== me);
  if (incoming.length === 0) return rumors;

  const serviceKeys = new Map<string, string | undefined>();
  const price = new Map<string, number | undefined>();
  const keep = new Set<string>();

  // Receipts that are for the signed-in user. Each is checked against the fan's own message.
  const receipts = await nostr.query([{ kinds: [9735], '#p': [me], limit: 500 }], { signal });
  const receiptsById = new Map(receipts.map((receipt) => [receipt.id, receipt]));

  if (!price.has(me)) {
    const events = await nostr.query([{ kinds: [VELVET_MESSAGE_PRICE_KIND], authors: [me], '#d': [VELVET_MESSAGE_PRICE_D], limit: 1 }], { signal });
    price.set(me, parseMessagePrice(events[0], me));
  }
  const priceSats = price.get(me);
  // A creator with no price accepts messages for free, so there is no receipt to check.
  if (!priceSats) return rumors;

  serviceKeys.set(me, await authorServicePubkey(nostr, me, signal));
  const service = serviceKeys.get(me);
  if (!service) return rumors.filter((rumor) => rumor.pubkey === me);

  for (const rumor of incoming) {
    const receiptId = rumor.tags.find(([n]) => n === VELVET_RECEIPT_TAG)?.[1];
    const receipt = receiptId ? receiptsById.get(receiptId) : undefined;
    if (!receipt) continue;
    if (receiptPaysMessageFee(receipt, { creatorPubkey: me, fanPubkey: rumor.pubkey, priceSats, nostrServicePubkey: service })) {
      keep.add(rumor.id);
    }
  }

  return rumors.filter((rumor) => rumor.pubkey === me || keep.has(rumor.id));
}

/** A conversation summary: the other party and the most recent message. */
export interface Thread {
  peer: string;
  messages: ChatRumor[];
}

/**
 * The signed-in user's private inbox. Only gift wraps addressed to the user are read.
 * A creator only shows messages that name a valid paid receipt. Fans see their own sent messages too.
 */
export function useVelvetInbox() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  return useQuery({
    queryKey: ['velvet-inbox', user?.pubkey ?? ''],
    queryFn: async ({ signal }) => {
      if (!user?.signer.nip44) return [] as Thread[];
      const wraps = await nostr.query([{ kinds: [1059], '#p': [user.pubkey], limit: 200 }], { signal });
      const rumors: ChatRumor[] = [];
      for (const wrap of wraps) {
        const rumor = await unwrapMessage(user.signer, wrap);
        if (rumor) rumors.push(rumor);
      }
      // Keep a message from a fan only when it names a receipt that really paid this creator's fee.
      // Messages the signed-in user sent are kept as the sender's own history.
      const verified = await verifyPaidMessages(nostr, user.pubkey, rumors, signal);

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
 * Send a message to a creator. The message names the receipt that paid for it. The
 * creator's inbox ignores messages without a paid receipt, so this is the only path.
 */
export function useSendMessage() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const queryClient = useQueryClient();
  return async (recipient: string, content: string, receiptId: string) => {
    if (!user?.signer.nip44) throw new Error('Log in with a signer that supports NIP-44 to send messages.');
    const rumor = buildRumor({ senderPubkey: user.pubkey, recipientPubkey: recipient, content, receiptId });
    // Send to the recipient, and keep a copy for the sender so their own history shows it.
    const toRecipient = await giftWrapMessage(user.signer, recipient, rumor);
    const toSelf = await giftWrapMessage(user.signer, user.pubkey, rumor);
    await nostr.event(toRecipient, { signal: AbortSignal.timeout(5000) });
    await nostr.event(toSelf, { signal: AbortSignal.timeout(5000) });
    await queryClient.invalidateQueries({ queryKey: ['velvet-inbox', user.pubkey] });
  };
}

