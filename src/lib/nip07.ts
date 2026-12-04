/** Whether a NIP-07 browser signer (e.g. a Nostr extension) is present at window.nostr. */
export function hasNip07Extension(): boolean {
  if (typeof window === 'undefined') return false;
  const provider = (window as { nostr?: { getPublicKey?: unknown } }).nostr;
  return Boolean(provider && typeof provider.getPublicKey === 'function');
}

/** Message shown when the user asks for extension login but none is installed. */
export const NO_EXTENSION_MESSAGE =
  'No Nostr browser extension found. Install a NIP-07 extension (such as Alby or nos2x), reload this page, and try again.';
