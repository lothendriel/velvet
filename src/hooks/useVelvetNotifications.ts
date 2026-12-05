import { useQuery } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useVelvetHidden } from '@/hooks/useVelvetHidden';
import { loadVelvetPosts } from '@/components/VelvetPosts';
import { FAVORITES_LIST, parseFavorites } from '@/lib/velvetFavorites';
import { isVelvetPost, type VelvetPost } from '@/lib/velvetPosts';

/** A notification for the bell. Only Velvet content from favorited creators is included. */
export interface VelvetNotification {
  id: string;
  kind: 'post';
  pubkey: string;
  createdAt: number;
  title: string;
  post: VelvetPost;
}

/** The moment (unix seconds) this account last opened the bell, stored on this device only. */
export function notificationSeenKey(pubkey: string): string {
  return `velvet-notifications-seen:${pubkey}`;
}

/** The moment (unix seconds) up to which the account cleared its bell list, stored on this device. */
export function notificationClearedKey(pubkey: string): string {
  return `velvet-notifications-cleared:${pubkey}`;
}

/** Reads the cleared time. Notifications at or before it are hidden from the list. */
export function readNotificationClearedAt(pubkey: string): number {
  if (!pubkey) return 0;
  try {
    const raw = localStorage.getItem(notificationClearedKey(pubkey));
    return raw ? Number(JSON.parse(raw)) || 0 : 0;
  } catch {
    return 0;
  }
}

/** Reads the saved time directly, so opening the bell updates the count straight away. */
export function readNotificationSeenAt(pubkey: string): number {
  if (!pubkey) return 0;
  try {
    const raw = localStorage.getItem(notificationSeenKey(pubkey));
    return raw ? Number(JSON.parse(raw)) || 0 : 0;
  } catch {
    return 0;
  }
}

/**
 * Notifications for the signed-in viewer: new Velvet posts, photos and videos from the creators they
 * favorited. Removed and hidden posts are left out, and locked posts show only what the viewer may see.
 *
 * Live shows are not included yet. A "goes live" alert needs a live-stream feed, which is not built.
 */
export function useVelvetNotifications() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const hidden = useVelvetHidden();
  const pubkey = user?.pubkey ?? '';

  const favoritesQuery = useQuery({
    queryKey: ['velvet-notifications-favorites', pubkey],
    queryFn: async ({ signal }) => {
      if (!pubkey) return [] as string[];
      const events = await nostr.query([{ kinds: [30000], authors: [pubkey], '#d': [FAVORITES_LIST], limit: 10 }], { signal });
      const latest = events.filter((event) => event.pubkey === pubkey).sort((a, b) => b.created_at - a.created_at)[0];
      return parseFavorites(latest, pubkey);
    },
    enabled: Boolean(pubkey),
    staleTime: 60_000,
  });

  const favorites = favoritesQuery.data ?? [];
  const postsQuery = useQuery({
    queryKey: ['velvet-notifications-posts', pubkey, favorites.join(',')],
    queryFn: async ({ signal }) => {
      if (!favorites.length) return [] as VelvetPost[];
      // The same loader and rules as the feed: newest version only, removed posts dropped, locked content only when viewable.
      return loadVelvetPosts(nostr, { authors: favorites.slice(0, 100), limit: 50 }, signal, user);
    },
    enabled: favorites.length > 0,
    staleTime: 30_000,
    retry: 1,
  });

  const notifications: VelvetNotification[] = (postsQuery.data ?? [])
    .filter((post) => isVelvetPost(post.event))
    .filter((post) => !hidden.data?.posts.has(post.address) && !hidden.data?.profiles.has(post.event.pubkey))
    .map((post) => ({
      id: post.address,
      kind: 'post' as const,
      pubkey: post.event.pubkey,
      createdAt: post.createdAt,
      title: post.title || 'New post',
      post,
    }))
    .sort((a, b) => b.createdAt - a.createdAt);

  return { notifications, isPending: favoritesQuery.isPending || postsQuery.isPending };
}

/**
 * Notifications still listed in the bell: the ones newer than the last clear.
 * Clearing hides older items from the list on this device. Nothing is deleted from relays.
 */
export function listedNotifications(notifications: VelvetNotification[], clearedAt: number): VelvetNotification[] {
  if (!clearedAt) return notifications;
  return notifications.filter((item) => item.createdAt > clearedAt);
}

/** Notifications newer than the last time the bell was opened. */
export function unreadNotificationCount(notifications: VelvetNotification[], seenAt: number): number {
  return notifications.filter((item) => item.createdAt > seenAt).length;
}
