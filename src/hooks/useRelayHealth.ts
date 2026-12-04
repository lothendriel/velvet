import { useEffect, useState } from 'react';
import { nextHealth, runProbe, summarize, type ProbeResult, type RelayHealth } from '@/lib/relayHealth';

/** Time between probes for one relay, once the status is confirmed. */
const PROBE_INTERVAL_MS = 30_000;

/** Faster re-checks while a status is still provisional, so it settles quickly. */
const EARLY_INTERVAL_MS = 5_000;

/** Backoff after a failed probe, capped, so a dead relay isn't hammered. */
const MAX_BACKOFF_MS = 5 * 60_000;

const INITIAL: RelayHealth = { status: 'checking', consecutiveFailures: 0, successes: 0, samples: 0, provisional: true };

/**
 * Health for each relay URL, from a rolling window of probes. Each relay runs its
 * own loop, so a slow relay never delays the others. Loops stop when the component
 * unmounts or the relay leaves the list. Failed relays back off, up to five minutes.
 */
export function useRelayHealth(urls: string[]): Record<string, RelayHealth> {
  const [health, setHealth] = useState<Record<string, RelayHealth>>({});
  const key = [...new Set(urls)].sort().join('|');

  useEffect(() => {
    const list = key ? key.split('|') : [];
    let active = true;
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const histories = new Map<string, ProbeResult[]>();

    const schedule = (url: string, delay: number) => {
      if (!active) return;
      timers.set(url, setTimeout(() => void probe(url), delay));
    };

    const probe = async (url: string) => {
      const result = await runProbe(url);
      if (!active) return;
      const history = nextHealth(histories.get(url) ?? [], result);
      histories.set(url, history);
      const summary = summarize(history);
      setHealth((current) => ({ ...current, [url]: summary }));
      // Re-check quickly while provisional, back off while failing, and use the normal cadence otherwise.
      const failures = summary.consecutiveFailures;
      let delay: number;
      if (failures > 0) delay = Math.min(PROBE_INTERVAL_MS * 2 ** failures, MAX_BACKOFF_MS);
      else if (summary.provisional) delay = EARLY_INTERVAL_MS;
      else delay = PROBE_INTERVAL_MS;
      schedule(url, delay);
    };

    for (const url of list) {
      setHealth((current) => (current[url] ? current : { ...current, [url]: INITIAL }));
      void probe(url);
    }

    return () => {
      active = false;
      for (const timer of timers.values()) clearTimeout(timer);
    };
  }, [key]);

  // Only relays still in the list are returned, so removed relays disappear immediately.
  const list = key ? key.split('|') : [];
  return Object.fromEntries(list.map((url) => [url, health[url] ?? INITIAL]));
}
