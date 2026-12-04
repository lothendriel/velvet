import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { applyAsCreator, fetchMyApplication, withdrawCreator, type CreatorStatus } from '@/lib/velvetModeration';

/** The signed-in user's creator application status, plus an action to apply. */
export function useCreatorApplication() {
  const { user } = useCurrentUser();
  const queryClient = useQueryClient();

  const statusQuery = useQuery({
    queryKey: ['velvet-my-application', user?.pubkey ?? ''],
    queryFn: async (): Promise<CreatorStatus> => {
      if (!user) return 'none';
      return (await fetchMyApplication(user.signer)).status;
    },
    enabled: Boolean(user),
    staleTime: 30_000,
    retry: false,
  });

  const apply = useMutation({
    mutationFn: () => {
      if (!user) throw new Error('Sign in to apply.');
      return applyAsCreator(user.signer);
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['velvet-my-application', user?.pubkey ?? ''], data.status);
    },
  });

  const withdraw = useMutation({
    mutationFn: () => {
      if (!user) throw new Error('Sign in to opt out.');
      return withdrawCreator(user.signer);
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['velvet-my-application', user?.pubkey ?? ''], data.status);
    },
  });

  return { status: statusQuery.data ?? 'none', isLoading: statusQuery.isPending && Boolean(user), apply, withdraw };
}
