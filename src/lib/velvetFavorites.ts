import type { NostrEvent } from '@nostrify/nostrify';

/** The owner's favorite creators list. A kind 30000 event whose `p` tags are the favorited pubkeys. */
export const FAVORITES_LIST = 'velvet-favorite-creators';

/** The favorited creator pubkeys in a favorites list. Only the list owner's own event counts. */
export function parseFavorites(event: NostrEvent | undefined, owner: string): string[] {
  if (!event || event.kind !== 30000 || event.pubkey !== owner || !event.tags.some(([name, value]) => name === 'd' && value === FAVORITES_LIST)) return [];
  return Array.from(new Set(event.tags.filter(([name, value]) => name === 'p' && /^[0-9a-f]{64}$/i.test(value)).map(([, value]) => value)));
}
