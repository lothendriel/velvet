import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { useSeoMeta } from '@unhead/react';
import { ArrowLeft, Globe, Moon, Sun } from 'lucide-react';
import { Link } from 'react-router-dom';
import { BlossomServerEditor } from '@/components/BlossomServerEditor';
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

/** Read the user's latest published relay list directly from relays. */
function usePublishedRelays(pubkey: string | undefined) {
  const { nostr } = useNostr();
  return useQuery({
    queryKey: ['velvet-published-relays', pubkey ?? ''],
    queryFn: async ({ signal }): Promise<PublishedRelay[]> => {
      if (!pubkey) return [];
      const [event] = await nostr.query([{ kinds: [RELAY_LIST_KIND], authors: [pubkey], limit: 1 }], { signal });
      if (!event) return [];
      return event.tags
        .filter(([name, url]) => name === 'r' && typeof url === 'string' && url.startsWith('wss://'))
        .map(([, url, marker]) => ({
          url,
          read: !marker || marker === 'read',
          write: !marker || marker === 'write',
        }));
    },
    enabled: Boolean(pubkey),
    staleTime: 30_000,
  });
}

function RelayList({ relays, loading }: { relays: PublishedRelay[] | undefined; loading: boolean }) {
  if (loading) return <div className="profile-card-skeleton" />;
  if (!relays || relays.length === 0) {
    return <p className="velvet-composer-note">No relay list published yet. Velvet uses its default relays until you publish one.</p>;
  }
  return (
    <ul className="settings-relay-list" aria-label="Your published relays">
      {relays.map((relay) => (
        <li key={relay.url} className="settings-relay-item">
          <span className="settings-relay-url">{relay.url}</span>
          <span className="settings-relay-mode">
            {relay.read && relay.write ? 'Read & write' : relay.read ? 'Read' : 'Write'}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function SettingsPage() {
  const { user } = useCurrentUser();
  const { theme, setTheme } = useTheme();
  const isCreator = useIsCreator(user?.pubkey);
  const relaysQuery = usePublishedRelays(user?.pubkey);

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
              <p className="velvet-composer-note">These are the relays you published on Nostr (NIP-65). Other Nostr apps can see the same list.</p>
              <RelayList relays={relaysQuery.data} loading={relaysQuery.isPending} />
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
