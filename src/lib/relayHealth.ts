/**
 * Relay health probe for Velvet's relay list.
 *
 * Opens a WebSocket to the relay, waits for it to open, and closes it. No Nostr
 * messages are sent, so the probe creates no events, subscriptions, or publishes.
 */

export type RelayHealthStatus = 'checking' | 'online' | 'slow' | 'offline';

export interface RelayHealth {
  status: RelayHealthStatus;
  /** Time to open the socket, in milliseconds. Only set when the relay connected. */
  latencyMs?: number;
}

/** A connection slower than this is reported as "slow" rather than "online". */
export const SLOW_THRESHOLD_MS = 1500;

/** Give up on a relay after this long. */
export const PROBE_TIMEOUT_MS = 5000;

/** Open a relay WebSocket and report whether it connected and how long it took. */
export function probeRelay(url: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<RelayHealth> {
  return new Promise((resolve) => {
    if (!/^wss?:\/\//i.test(url)) {
      resolve({ status: 'offline' });
      return;
    }

    const started = performance.now();
    let settled = false;
    let socket: WebSocket | undefined;

    const finish = (result: RelayHealth) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket?.close();
      } catch {
        // Closing a socket that never opened can throw in some browsers.
      }
      resolve(result);
    };

    const timer = setTimeout(() => finish({ status: 'offline' }), timeoutMs);

    try {
      socket = new WebSocket(url);
    } catch {
      finish({ status: 'offline' });
      return;
    }

    socket.onopen = () => {
      const latencyMs = Math.round(performance.now() - started);
      finish({ status: latencyMs > SLOW_THRESHOLD_MS ? 'slow' : 'online', latencyMs });
    };
    socket.onerror = () => finish({ status: 'offline' });
    socket.onclose = () => finish({ status: 'offline' });
  });
}

/** Human-readable label for a status. Always shown next to the LED. */
export function healthLabel(health: RelayHealth | undefined): string {
  if (!health || health.status === 'checking') return 'Checking…';
  if (health.status === 'online') return `Online${health.latencyMs !== undefined ? ` · ${health.latencyMs} ms` : ''}`;
  if (health.status === 'slow') return `Slow${health.latencyMs !== undefined ? ` · ${health.latencyMs} ms` : ''}`;
  return 'Offline';
}
