import { useQuery } from '@tanstack/react-query';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { fetchModeratorStatus } from '@/lib/velvetModeration';

/**
 * True when the signed-in account is a Velvet moderator. The Worker decides this from
 * its moderator list. Errors and logged-out users are treated as not a moderator.
 */
export function useIsModerator(): boolean {
  const { user } = useCurrentUser();
  const query = useQuery({
    queryKey: ['velvet-is-moderator', user?.pubkey ?? ''],
    queryFn: async () => {
      if (!user) return false;
      try {
        return (await fetchModeratorStatus(user.signer)).moderator;
      } catch {
        return false;
      }
    },
    enabled: Boolean(user),
    staleTime: 5 * 60_000,
    retry: false,
  });
  return user ? query.data === true : false;
}
