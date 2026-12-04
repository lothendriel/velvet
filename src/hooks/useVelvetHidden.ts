import { useQuery } from '@tanstack/react-query';
import { fetchHidden } from '@/lib/velvetModeration';

/**
 * Posts and profiles hidden by Velvet moderators. Feeds and directories use this
 * to filter them out. If the moderation API is unreachable, nothing is hidden
 * and the app keeps working.
 */
export function useVelvetHidden() {
  return useQuery({
    queryKey: ['velvet-hidden'],
    queryFn: async () => {
      try {
        const data = await fetchHidden();
        return { posts: new Set(data.posts), profiles: new Set(data.profiles) };
      } catch {
        return { posts: new Set<string>(), profiles: new Set<string>() };
      }
    },
    staleTime: 60_000,
    retry: false,
  });
}
