import { useEffect } from 'react';
import { useSeoMeta } from '@unhead/react';
import { ArrowLeft, Globe, Moon, Sun, Wallet } from 'lucide-react';
import { Link } from 'react-router-dom';
import { BlossomServerEditor } from '@/components/BlossomServerEditor';
import { VelvetRelayChooser } from '@/components/VelvetRelayChooser';
import { WalletPanel } from '@/components/WalletModal';
import { useAppContext } from '@/hooks/useAppContext';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useTheme } from '@/hooks/useTheme';
import { useIsCreator } from '@/lib/velvetCreator';

/** Kind 10002: NIP-65 relay list, as published by the user on Nostr. */
const RELAY_LIST_KIND = 10002;

interface PublishedRelay {
  url: string;
  read: boolean;
  write: boolean;
}

/**
 * The user's published relay list, from the stored NIP-65 copy in app config (kind 10002, synced at login).
 * This is the unfiltered list. Velvet's own choices are applied separately, so excluding every relay
 * here can never hide the list needed to add them back.
 */
function usePublishedRelays(): PublishedRelay[] {
  const { config } = useAppContext();
  return config.relayMetadata.relays.map((relay) => ({ url: relay.url, read: relay.read, write: relay.write }));
}

export function SettingsPage() {
  const { user } = useCurrentUser();
  const { theme, setTheme } = useTheme();
  const isCreator = useIsCreator(user?.pubkey);
  const publishedRelays = usePublishedRelays();

  useSeoMeta({ title: 'Settings — Velvet', description: 'Your Velvet account settings.' });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    document.documentElement.classList.toggle('light', theme !== 'dark');
    document.documentElement.style.colorScheme = theme === 'dark' ? 'dark' : 'light';
  }, [theme]);

  return (
    <main className="profile-page velvet-app">
      <header className="profile-topbar">
        <Link className="profile-back" to="/"><ArrowLeft size={17} /> Velvet</Link>
        <span className="profile-top-brand">Settings</span>
        <div className="profile-top-actions">
          <button className="icon-button theme-toggle" aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
            {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
          </button>
        </div>
      </header>

      <div className="profile-content settings-content">
        <header className="directory-page-heading">
          <span className="eyebrow">ACCOUNT</span>
          <h1>Settings</h1>
          <p>Choose how your Velvet account connects to Nostr.</p>
        </header>

        {!user ? (
          <div className="profile-empty"><strong>Log in to manage settings</strong><span>Open the Join menu on the home page to log in.</span></div>
        ) : (
          <>
            <section className="profile-section" aria-labelledby="settings-relays-title">
              <div className="profile-section-heading">
                <div><span className="eyebrow">RELAYS</span><h2 id="settings-relays-title">Your relays</h2></div>
                <Globe size={16} aria-hidden="true" />
              </div>
              <p className="velvet-composer-note">These are the relays you published on Nostr (NIP-65). Choosing relays below changes only what Velvet uses. Your Nostr relay list stays the same.</p>
              <VelvetRelayChooser published={publishedRelays} />
            </section>

            <section className="profile-section" aria-labelledby="settings-wallet-title">
              <div className="profile-section-heading">
                <div><span className="eyebrow">PAYMENTS</span><h2 id="settings-wallet-title">Wallet settings</h2></div>
                <Wallet size={16} aria-hidden="true" />
              </div>
              <p className="velvet-composer-note">Connect a lightning wallet to send zaps.</p>
              <WalletPanel />
            </section>

            {isCreator && (
              <section className="profile-section" aria-labelledby="settings-media-title">
                <div className="profile-section-heading">
                  <div><span className="eyebrow">CREATOR TOOLS</span><h2 id="settings-media-title">Media servers</h2></div>
                </div>
                <BlossomServerEditor />
              </section>
            )}
          </>
        )}
      </div>

      <footer className="profile-footer"><Link to="/">Velvet</Link><span>Built on Nostr · Vibed with Shakespeare</span></footer>
    </main>
  );
}
