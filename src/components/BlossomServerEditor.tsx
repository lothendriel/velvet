import { useEffect, useState } from 'react';
import { useNostr } from '@nostrify/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, HardDrive, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { parseBlossomServerList, APP_BLOSSOM_SERVERS } from '@/lib/appBlossom';

/** Kind 10063: BUD-03 user server list. Replaceable event, `server` tags only. */
export const BLOSSOM_SERVER_LIST_KIND = 10063;

/**
 * Validate and normalize a Blossom server URL. Must be https (the upload and
 * download paths are not safe over plain http), with no query or fragment.
 * Returns the URL with a trailing slash removed, or an error message.
 */
export function normalizeServerUrl(input: string): { url: string } | { error: string } {
  const trimmed = input.trim();
  if (!trimmed) return { error: 'Enter a server address.' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { error: 'That is not a valid web address.' };
  }
  if (parsed.protocol !== 'https:') return { error: 'Servers must use https://.' };
  if (parsed.search || parsed.hash) return { error: 'Use the server’s base address, without query or fragment.' };
  return { url: parsed.origin + parsed.pathname.replace(/\/+$/, '') };
}

/** Compare server URLs ignoring case and a trailing slash. */
function sameServer(a: string, b: string): boolean {
  return a.toLowerCase().replace(/\/+$/, '') === b.toLowerCase().replace(/\/+$/, '');
}

/** Read the creator's latest kind 10063 list from relays. */
function useOwnServerList(pubkey: string | undefined) {
  const { nostr } = useNostr();
  return useQuery({
    queryKey: ['velvet-blossom-server-list', pubkey ?? ''],
    queryFn: async ({ signal }) => {
      if (!pubkey) return undefined;
      const events = await nostr.query([{ kinds: [BLOSSOM_SERVER_LIST_KIND], authors: [pubkey], limit: 1 }], { signal });
      return events[0];
    },
    enabled: Boolean(pubkey),
    staleTime: 30_000,
  });
}

/**
 * Creator control to choose which Blossom servers host their media.
 * Publishes a BUD-03 kind 10063 list, most trusted server first. Uploads follow this list.
 */
export function BlossomServerEditor() {
  const { user } = useCurrentUser();
  const queryClient = useQueryClient();
  const { mutateAsync: publish, isPending } = useNostrPublish();
  const listQuery = useOwnServerList(user?.pubkey);
  const [servers, setServers] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [loaded, setLoaded] = useState(false);

  // Load the stored list once the relay query returns. If the creator has no list, start from the app defaults.
  useEffect(() => {
    if (loaded || listQuery.isPending) return;
    const fromRelay = listQuery.data ? parseBlossomServerList(listQuery.data) : [];
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setServers(fromRelay.length > 0 ? fromRelay : [...APP_BLOSSOM_SERVERS.servers]);
    setLoaded(true);
  }, [listQuery.isPending, listQuery.data, loaded]);

  if (!user) return null;

  const addServer = () => {
    setError('');
    setSaved('');
    const result = normalizeServerUrl(draft);
    if ('error' in result) return setError(result.error);
    if (servers.some((server) => sameServer(server, result.url))) return setError('That server is already in your list.');
    setServers((current) => [...current, result.url]);
    setDraft('');
  };

  const move = (index: number, direction: -1 | 1) => {
    setServers((current) => {
      const target = index + direction;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const remove = (index: number) => {
    setSaved('');
    setServers((current) => current.filter((_, i) => i !== index));
  };

  const save = async () => {
    setError('');
    setSaved('');
    if (servers.length === 0) return setError('Add at least one server. Uploads need a server to go to.');
    try {
      const event = await publish({
        kind: BLOSSOM_SERVER_LIST_KIND,
        content: '',
        tags: [
          ...servers.map((server) => ['server', server]),
          ['client', 'Velvet'],
          ['alt', 'Velvet media server list (Blossom, BUD-03).'],
        ],
      });
      queryClient.setQueryData(['velvet-blossom-server-list', user.pubkey], event);
      setSaved('Server list saved. New uploads will use it.');
    } catch {
      setError('Server list did not save. Check your relay connection and try again.');
    }
  };

  const busy = isPending || listQuery.isPending;

  return (
    <section className="velvet-server-editor" aria-labelledby="velvet-server-editor-title">
      <div className="velvet-server-head">
        <HardDrive size={16} aria-hidden="true" />
        <div>
          <h3 id="velvet-server-editor-title" className="velvet-post-title">Media servers</h3>
          <p className="velvet-composer-note">
            Choose where your photos and videos are hosted. Uploads go to the first server in the list, and viewers load media from the servers you choose. Put the server you trust most first.
          </p>
        </div>
      </div>

      <p className="velvet-server-warning" role="note">
        Some media servers prohibit adult content, and any server can remove files. Keep a copy of your media somewhere else.
      </p>

      {busy && !loaded ? (
        <div className="profile-card-skeleton" />
      ) : servers.length === 0 ? (
        <p className="velvet-composer-note">No servers yet. Add one below.</p>
      ) : (
        <ol className="velvet-server-list" aria-label="Media servers in order of preference">
          {servers.map((server, index) => (
            <li key={server} className="velvet-server-item">
              <span className="velvet-server-index">{index + 1}</span>
              <span className="velvet-server-url">{server}</span>
              <Button type="button" variant="ghost" size="icon" aria-label={`Move ${server} up`} disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={14} /></Button>
              <Button type="button" variant="ghost" size="icon" aria-label={`Move ${server} down`} disabled={index === servers.length - 1} onClick={() => move(index, 1)}><ArrowDown size={14} /></Button>
              <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${server}`} onClick={() => remove(index)}><Trash2 size={14} /></Button>
            </li>
          ))}
        </ol>
      )}

      <div className="velvet-server-add">
        <label className="velvet-field">
          <span className="visually-hidden">Add a media server (https address)</span>
          <Input
            value={draft}
            onChange={(event) => { setDraft(event.target.value); setError(''); }}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addServer(); } }}
            placeholder="https://your-blossom-server.example"
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'velvet-server-error' : undefined}
          />
        </label>
        <Button type="button" variant="outline" onClick={addServer} disabled={!draft.trim()}><Plus size={14} /> Add</Button>
      </div>

      {error && <p id="velvet-server-error" className="error-message" role="alert">{error}</p>}
      {saved && <p className="velvet-server-saved" role="status">{saved}</p>}

      <div className="velvet-composer-actions">
        <Button type="button" className="primary-button" onClick={() => void save()} disabled={busy || servers.length === 0}>
          {isPending ? 'Saving…' : 'Save server list'}
        </Button>
      </div>
    </section>
  );
}
