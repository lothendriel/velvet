import { useQueries } from '@tanstack/react-query';
import { probeRelay, type RelayHealth } from '@/lib/relayHealth';

/** How often to re-check relay health while the settings page is open. */
const RECHECK_MS = 60_000;

/**
 * Health for a set of relay URLs. Each relay has its own query, so a fast relay's
 * light turns green as soon as it connects, without waiting for slow relays.
 * Each relay is re-checked every minute while the component is mounted.
 */
export function useRelayHealth(urls: string[]): Record<string, RelayHealth | undefined> {
  const results = useQueries({
    queries: urls.map((url) => ({
      queryKey: ['velvet-relay-health', url],
      queryFn: () => probeRelay(url),
      refetchInterval: RECHECK_MS,
      staleTime: RECHECK_MS / 2,
      retry: false,
    })),
  });
  return Object.fromEntries(urls.map((url, index) => [url, results[index]?.data]));
}
