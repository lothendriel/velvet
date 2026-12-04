/**
 * Relay health for Velvet's relay list.
 *
 * A probe connects over WebSocket and sends one harmless NIP-01 request: a
 * `REQ` for at most one kind 0 event from a fixed pubkey, closed with `CLOSE`
 * straight after. It counts as healthy only when the relay answers with
 * `EOSE`, `EVENT`, or `CLOSED` for that subscription. Opening a socket is not
 * enough, because a relay can accept connections and still refuse Nostr traffic.
 *
 * No events are created, published, or stored. Results are smoothed over a
 * rolling window, so one bad sample doesn't flip the light.
 */

export type RelayHealthStatus = 'checking' | 'online' | 'degraded' | 'offline';

export interface RelayHealth {
  status: RelayHealthStatus;
  /** Latest successful round-trip in milliseconds, if any probe has succeeded. */
  latencyMs?: number;
  /** Consecutive failed probes. Resets on success. */
  consecutiveFailures: number;
  /** Probes in the rolling window that succeeded. */
  successes: number;
  /** Total probes in the rolling window. */
  samples: number;
  /** True until enough probes exist to confirm the status. The light is still shown. */
  provisional: boolean;
}

/** A successful probe slower than this counts as degraded. */
export const SLOW_THRESHOLD_MS = 2000;

/** Give up on one probe after this long. */
export const PROBE_TIMEOUT_MS = 6000;

/** Rolling window size. Status is decided over the last N probes. */
export const WINDOW_SIZE = 5;

/** Fixed, public pubkey used for the probe query. Any valid 64-hex pubkey works. */
const PROBE_AUTHOR = '3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d';

/** One probe outcome. */
export interface ProbeResult {
  ok: boolean;
  latencyMs?: number;
}

/**
 * Run one probe. Resolves when the relay answers the probe request, or fails
 * on error, close, or timeout. Never throws.
 */
export function runProbe(url: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<ProbeResult> {
  return new Promise((resolve) => {
    if (!/^wss:\/\//i.test(url)) {
      resolve({ ok: false });
      return;
    }

    const subId = `velvet-probe-${Math.random().toString(36).slice(2, 10)}`;
    const started = performance.now();
    let socket: WebSocket | undefined;
    let settled = false;

    const finish = (result: ProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (socket && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify(['CLOSE', subId]));
        }
        socket?.close();
      } catch {
        // The socket may already be closed.
      }
      resolve(result);
    };

    const timer = setTimeout(() => finish({ ok: false }), timeoutMs);

    try {
      socket = new WebSocket(url);
    } catch {
      finish({ ok: false });
      return;
    }

    socket.onopen = () => {
      try {
        socket?.send(JSON.stringify(['REQ', subId, { kinds: [0], authors: [PROBE_AUTHOR], limit: 1 }]));
      } catch {
        finish({ ok: false });
      }
    };

    socket.onmessage = (message) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(message.data));
      } catch {
        return;
      }
      if (!Array.isArray(parsed) || parsed[1] !== subId) return;
      const verb = parsed[0];
      // EOSE, EVENT: the relay is serving the request. CLOSED: it refused, but it still answered as a Nostr relay.
      if (verb === 'EOSE' || verb === 'EVENT' || verb === 'CLOSED') {
        finish({ ok: true, latencyMs: Math.round(performance.now() - started) });
      }
    };

    socket.onerror = () => finish({ ok: false });
    socket.onclose = () => finish({ ok: false });
  });
}

/** Result of applying one probe to a relay's rolling history. */
export function nextHealth(previous: ProbeResult[], result: ProbeResult): ProbeResult[] {
  return [...previous, result].slice(-WINDOW_SIZE);
}

/**
 * Decide the light from the rolling window. Needs at least 3 samples before
 * it leaves "checking". Offline needs a clear majority of failures, and the
 * latest two probes both failing, so one bad moment doesn't flip it.
 */
export function summarize(history: ProbeResult[]): RelayHealth {
  const samples = history.length;
  const successes = history.filter((r) => r.ok).length;
  let consecutiveFailures = 0;
  for (let i = history.length - 1; i >= 0 && !history[i].ok; i--) consecutiveFailures++;
  const latest = [...history].reverse().find((r) => r.ok);
  const latencyMs = latest?.latencyMs;

  const base = { latencyMs, consecutiveFailures, successes, samples, provisional: samples < MIN_CONFIRMED_SAMPLES };

  // Nothing yet: keep checking.
  if (samples === 0) return { ...base, status: 'checking' };

  // One or two samples: show the provisional result from the latest probe.
  if (samples < MIN_CONFIRMED_SAMPLES) {
    const latestOk = history[history.length - 1].ok;
    if (!latestOk) return { ...base, status: 'offline' };
    const slow = (latestOk && (latest?.latencyMs ?? 0) > SLOW_THRESHOLD_MS);
    return { ...base, status: slow ? 'degraded' : 'online' };
  }

  const ratio = successes / samples;
  if (consecutiveFailures >= 2 || ratio < 0.5) return { ...base, status: 'offline' };

  const recentOk = history.slice(-3).filter((r) => r.ok);
  const recentSlow = recentOk.some((r) => (r.latencyMs ?? 0) > SLOW_THRESHOLD_MS);
  if (ratio < 1 || recentSlow) return { ...base, status: 'degraded' };
  return { ...base, status: 'online' };
}

/** Samples needed before a status is treated as confirmed rather than provisional. */
export const MIN_CONFIRMED_SAMPLES = 3;

/** Human-readable label. Always shown beside the light, so status never depends on colour. */
export function healthLabel(health: RelayHealth | undefined): string {
  if (!health || health.status === 'checking') return 'Checking…';
  const latency = health.latencyMs !== undefined && health.status !== 'offline' ? ` · ${health.latencyMs} ms` : '';
  const suffix = health.provisional ? ' (checking)' : '';
  if (health.status === 'online') return `Online${latency}${suffix}`;
  if (health.status === 'degraded') return `Degraded${latency}${suffix}`;
  return `Offline${suffix}`;
}
