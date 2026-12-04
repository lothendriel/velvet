import { useQuery } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';

/** The owner's self-identification list. Opted-in creators have this list with their own pubkey as a `p` tag. */
export const CREATOR_LIST = 'velvet-adult-creators';

/** Whether a self-identification list event declares this pubkey as a creator. */
export function listIsSelfDeclared(event: NostrEvent | undefined, identifier: string, pubkey: string): boolean {
  if (!event || event.kind !== 30000 || event.pubkey !== pubkey) return false;
  if (!event.tags.some(([name, value]) => name === 'd' && value === identifier)) return false;
  return event.tags.some(([name, value]) => name === 'p' && value === pubkey);
}

/** Whether the given pubkey has opted in as a Velvet creator. Used to gate creator-only tools. */
export function useIsCreator(pubkey: string | undefined): boolean {
  const { nostr } = useNostr();
  const query = useQuery({
    queryKey: ['velvet-profile-role', pubkey ?? ''],
    queryFn: async ({ signal }) => {
      if (!pubkey) return undefined;
      const events = await nostr.query([{ kinds: [30000], authors: [pubkey], '#d': [CREATOR_LIST], limit: 10 }], { signal });
      return events.filter((event) => event.kind === 30000 && event.pubkey === pubkey && event.tags.some(([name, value]) => name === 'd' && value === CREATOR_LIST)).sort((a, b) => b.created_at - a.created_at)[0];
    },
    enabled: Boolean(pubkey),
    staleTime: 60_000,
  });
  return listIsSelfDeclared(query.data, CREATOR_LIST, pubkey ?? '');
}
