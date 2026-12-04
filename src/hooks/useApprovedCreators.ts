import { useQuery } from '@tanstack/react-query';
import { fetchApprovedCreators } from '@/lib/velvetModeration';

/**
 * Pubkeys a Velvet moderator has approved as creators. A self-declared creator
 * list on Nostr is not enough to appear publicly. If the API is unreachable,
 * nobody is treated as approved.
 */
export function useApprovedCreators() {
  return useQuery({
    queryKey: ['velvet-approved-creators'],
    queryFn: async () => {
      try {
        const data = await fetchApprovedCreators();
        return new Set(data.pubkeys);
      } catch {
        return new Set<string>();
      }
    },
    staleTime: 60_000,
    retry: false,
  });
}
