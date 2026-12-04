import { useEffect } from 'react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useVelvetInbox } from '@/hooks/useVelvetMessages';
import { readClearedAt } from '@/lib/velvetClearedMessages';

/** The moment (unix seconds) this account last opened its inbox, stored on this device only. */
function lastSeenKey(pubkey: string): string {
  return `velvet-messages-seen:${pubkey}`;
}

/** Reads the saved time directly, so a change made on the messages page shows up straight away. */
function readSeenAt(pubkey: string): number {
  if (!pubkey) return 0;
  try {
    const raw = localStorage.getItem(lastSeenKey(pubkey));
    return raw ? Number(JSON.parse(raw)) || 0 : 0;
  } catch {
    return 0;
  }
}

/**
 * Number of inbox messages that arrived from someone else after the account last opened the inbox.
 * Only verified messages are in the inbox, so a hidden or unchecked message never counts.
 */
export function useUnreadMessages(): number {
  const { user } = useCurrentUser();
  const inbox = useVelvetInbox();
  const seenAt = readSeenAt(user?.pubkey ?? '');
  if (!user) return 0;
  let count = 0;
  for (const thread of inbox.data?.threads ?? []) {
    // Messages cleared on this device are hidden, so they do not count as unread.
    const clearedAt = readClearedAt(user.pubkey, thread.peer);
    for (const message of thread.messages) {
      if (message.pubkey !== user.pubkey && message.created_at > seenAt && message.created_at > clearedAt) count++;
    }
  }
  return count;
}

/** Marks the inbox as read for the signed-in account when the messages page opens. */
export function useMarkMessagesRead(): void {
  const { user } = useCurrentUser();
  const pubkey = user?.pubkey ?? '';
  useEffect(() => {
    if (!pubkey) return;
    try {
      localStorage.setItem(lastSeenKey(pubkey), JSON.stringify(Math.floor(Date.now() / 1000)));
    } catch {
      // Storage can be unavailable (private mode). The badge then stays until a later save works.
    }
  }, [pubkey]);
}
