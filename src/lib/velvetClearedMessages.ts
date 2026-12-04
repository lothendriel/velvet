/**
 * "Clear" hides a conversation's older messages on this device only. Nothing is deleted from relays,
 * and the other party keeps their copy. Paid-block checks still read the full history, so clearing
 * never resets a fan's block.
 */

function clearedKey(viewer: string, peer: string): string {
  return `velvet-messages-cleared:${viewer}:${peer}`;
}

/** The unix time (seconds) up to which this conversation is cleared. 0 means nothing is cleared. */
export function readClearedAt(viewer: string, peer: string): number {
  if (!viewer || !peer) return 0;
  try {
    const raw = localStorage.getItem(clearedKey(viewer, peer));
    return raw ? Number(JSON.parse(raw)) || 0 : 0;
  } catch {
    return 0;
  }
}

/** Clears everything up to now for this conversation on this device. */
export function clearConversation(viewer: string, peer: string, now = Math.floor(Date.now() / 1000)): void {
  if (!viewer || !peer) return;
  try {
    localStorage.setItem(clearedKey(viewer, peer), JSON.stringify(now));
  } catch {
    // Storage can be unavailable. The messages then stay visible.
  }
}

/** Messages after the clear time. Older messages are hidden, not removed. */
export function visibleAfterClear<T extends { created_at: number }>(messages: T[], clearedAt: number): T[] {
  if (!clearedAt) return messages;
  return messages.filter((message) => message.created_at > clearedAt);
}
