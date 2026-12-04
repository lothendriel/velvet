import { ReactNode } from 'react';
import { useNostrLogin } from '@nostrify/react/login';
import { useNWCInternal as useNWCHook } from '@/hooks/useNWC';
import { NWCContext } from '@/hooks/useNWCContext';

function NWCScope({ scope, children }: { scope: string; children: ReactNode }) {
  const nwc = useNWCHook(scope);
  return <NWCContext.Provider value={nwc}>{children}</NWCContext.Provider>;
}

/**
 * Wallets belong to the account that added them. The scope is the current login, and the
 * scope's key remounts the state when the user switches accounts, so wallets never carry over.
 */
export function NWCProvider({ children }: { children: ReactNode }) {
  const { logins } = useNostrLogin();
  const scope = logins[0]?.pubkey ?? 'anon';
  return <NWCScope key={scope} scope={scope}>{children}</NWCScope>;
}
