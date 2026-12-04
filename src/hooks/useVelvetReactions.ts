import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';
import { useCurrentUser } from '@/hooks/useCurrentUser';

/** The reaction emoji Velvet offers on posts. Each one is a standard NIP-25 kind 7 event. */
export const VELVET_REACTIONS = ['❤️', '😄', '🍆'] as const;
export type VelvetReaction = (typeof VELVET_REACTIONS)[number];

export interface ReactionTally {
  /** How many distinct people reacted with each emoji. */
  counts: Record<string, number>;
  /** Emoji the signed-in user has already used on this post. */
  mine: Set<string>;
}

/** Reaction counts for one post, plus the viewer's own reactions, all read from relays. */
export function useVelvetReactions(eventId: string, authorPubkey: string) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const viewer = user?.pubkey ?? '';

  return useQuery({
    queryKey: ['velvet-reactions', eventId, viewer],
    queryFn: async ({ signal }): Promise<ReactionTally> => {
      const events = await nostr.query([{ kinds: [7], '#e': [eventId], limit: 500 }], { signal });
      return tallyReactions(events, viewer);
    },
    enabled: Boolean(eventId),
    staleTime: 30_000,
    retry: 1,
  });
}

/**
 * Count one reaction per person per emoji. Only the newest reaction from each
 * person is kept, and only the known Velvet emoji are counted.
 */
export function tallyReactions(events: NostrEvent[], viewer: string): ReactionTally {
  const latest = new Map<string, NostrEvent>();
  for (const event of events) {
    if (event.kind !== 7) continue;
    const key = `${event.pubkey}:${event.content}`;
    const previous = latest.get(key);
    if (!previous || event.created_at > previous.created_at) latest.set(key, event);
  }

  const counts: Record<string, number> = {};
  const mine = new Set<string>();
  for (const event of latest.values()) {
    if (!(VELVET_REACTIONS as readonly string[]).includes(event.content)) continue;
    counts[event.content] = (counts[event.content] ?? 0) + 1;
    if (viewer && event.pubkey === viewer) mine.add(event.content);
  }
  return { counts, mine };
}

/** Use from a publish handler to refresh a post's reaction counts. */
export function useInvalidateReactions() {
  const queryClient = useQueryClient();
  return (eventId: string) => queryClient.invalidateQueries({ queryKey: ['velvet-reactions', eventId] });
}
