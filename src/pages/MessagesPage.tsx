import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useSeoMeta } from '@unhead/react';
import { Loader2, Lock, Send } from 'lucide-react';
import { nip19 } from 'nostr-tools';
import { useAuthor } from '@/hooks/useAuthor';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useToast } from '@/hooks/useToast';
import { useVelvetInbox, useSendMessage, type Thread } from '@/hooks/useVelvetMessages';
import { useApprovedCreators } from '@/hooks/useApprovedCreators';
import { useMarkMessagesRead } from '@/hooks/useUnreadMessages';
import { MessageCreatorPanel } from '@/components/VelvetMessages';
import { ProfileAvatar } from '@/components/ProfileAvatar';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { ChatRumor } from '@/lib/velvetMessages';
import { clearConversation, readClearedAt, visibleAfterClear } from '@/lib/velvetClearedMessages';

/** The signed-in user's private messages. Creators see paid fan messages and can reply. */
export function MessagesPage() {
  useSeoMeta({ title: 'Messages — Velvet', description: 'Your private Velvet messages.' });
  const { user } = useCurrentUser();
  const inbox = useVelvetInbox();
  useMarkMessagesRead();
  const [params, setParams] = useSearchParams();
  const selected = params.get('with') ?? undefined;

  const threads = inbox.data?.threads ?? [];
  // Messages whose payment check could not finish. They are hidden until a later refresh can verify them.
  const unverified = inbox.data?.unverified ?? 0;
  const active = useMemo(() => threads.find((thread) => thread.peer === selected) ?? threads[0], [threads, selected]);

  // Size the two-column area to the space left under the page heading, so the window itself never scrolls.
  // Only the message list scrolls inside the thread.
  const layoutRef = useRef<HTMLDivElement>(null);
  const [layoutHeight, setLayoutHeight] = useState<CSSProperties | undefined>();
  useLayoutEffect(() => {
    const measure = () => {
      const top = layoutRef.current?.getBoundingClientRect().top;
      if (top === undefined) return;
      const footer = document.querySelector('.profile-footer')?.getBoundingClientRect().height ?? 0;
      // Keep room for the footer and the page's bottom padding.
      const available = window.innerHeight - top - footer - 48;
      setLayoutHeight(window.matchMedia('(min-width: 768px)').matches ? { height: Math.max(360, available) } : undefined);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [threads.length]);

  if (!user) {
    return (
      <main className="profile-page">
        <div className="profile-content"><div className="profile-empty"><strong>Log in to see your messages</strong><span>Open the Join menu at the top of the page.</span></div></div>
      </main>
    );
  }

  return (
    <main className="profile-page">
      <div className="profile-content settings-content">
        <header className="directory-page-heading">
          <span className="eyebrow">PRIVATE</span>
          <h1>Messages</h1>
          <p>Paid messages from fans appear here. Reply to start a conversation.</p>
        </header>

        {unverified > 0 && (
          <p role="status" className="text-sm text-muted-foreground">
            {unverified} {unverified === 1 ? 'message is' : 'messages are'} hidden while Velvet checks {unverified === 1 ? 'its' : 'their'} payment with the creator's Lightning service. This clears on refresh.
          </p>
        )}
        {inbox.isPending ? (
          <div className="profile-card-skeleton" />
        ) : threads.length === 0 ? (
          <div className="profile-empty"><Lock size={20} /><strong>No messages yet</strong><span>Messages from fans appear here once they have paid to message you.</span></div>
        ) : (
          <div ref={layoutRef} style={layoutHeight} className="grid items-start gap-4 md:grid-cols-[minmax(0,260px)_1fr]">
            <div className="md:sticky md:top-20 md:h-full md:overflow-y-auto">
              <ThreadList threads={threads} activePeer={active?.peer} onSelect={(peer) => setParams({ with: peer })} />
            </div>
            {active && <ThreadView key={active.peer} thread={active} />}
          </div>
        )}
      </div>
      <footer className="profile-footer"><Link to="/">Velvet</Link><span>Built on Nostr · Vibed with Shakespeare</span></footer>
    </main>
  );
}

function ThreadList({ threads, activePeer, onSelect }: { threads: Thread[]; activePeer?: string; onSelect: (peer: string) => void }) {
  return (
    <ul className="grid gap-2" aria-label="Conversations">
      {threads.map((thread) => (
        <li key={thread.peer}>
          <button
            type="button"
            onClick={() => onSelect(thread.peer)}
            aria-current={thread.peer === activePeer ? 'true' : undefined}
            className={`flex w-full items-center justify-start rounded-lg border px-3 py-2 text-left text-sm transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none ${thread.peer === activePeer ? 'border-primary bg-accent' : 'bg-card'}`}
          >
            <PeerName pubkey={thread.peer} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function PeerName({ pubkey }: { pubkey: string }) {
  const { data } = useAuthor(pubkey);
  const name = data?.metadata?.display_name || data?.metadata?.name || `${pubkey.slice(0, 8)}…`;
  const picture = data?.metadata?.picture?.startsWith('https://') ? data.metadata.picture : undefined;
  return (
    <span className="flex items-center gap-2 truncate">
      <ProfileAvatar className="h-6 w-6" src={picture} name={name} />
      <span className="truncate">{name}</span>
    </span>
  );
}

function ThreadView({ thread }: { thread: Thread }) {
  const { user } = useCurrentUser();
  const send = useSendMessage();
  const { toast } = useToast();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const npub = nip19.npubEncode(thread.peer);
  // Clearing hides older messages on this device only. The paid-block logic still reads the full thread.
  const viewer = user?.pubkey ?? '';
  const [clearedAt, setClearedAt] = useState(() => readClearedAt(viewer, thread.peer));
  const visibleMessages = visibleAfterClear(thread.messages, clearedAt);
  const clearThread = () => {
    if (!window.confirm('Clear this conversation on this device? The messages stay on Nostr and the other person keeps theirs.')) return;
    clearConversation(viewer, thread.peer);
    setClearedAt(readClearedAt(viewer, thread.peer));
  };
  // Creators are the moderator-approved accounts. Anyone else replying here is a fan who paid for the block.
  const approved = useApprovedCreators();
  const isCreator = Boolean(user && approved.data?.has(user.pubkey));
  const isFan = !isCreator;

  const reply = async () => {
    const body = text.trim();
    if (!body) return;
    setBusy(true);
    try {
      // A creator's reply names no receipt: the fan already paid to open this thread.
      await send(thread.peer, body);
      setText('');
    } catch (error) {
      toast({ title: 'Reply not sent', description: error instanceof Error ? error.message : 'Unknown error', variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex min-h-0 flex-col gap-3 md:h-full" aria-labelledby="thread-title">
      <div className="flex shrink-0 items-center justify-between gap-2">
        <h2 id="thread-title" className="text-base font-semibold"><PeerName pubkey={thread.peer} /></h2>
        <div className="flex shrink-0 items-center gap-3">
          <button type="button" className="text-xs text-muted-foreground underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" onClick={clearThread}>Clear conversation</button>
          <Link className="text-xs text-muted-foreground" to={`/${npub}`}>View profile</Link>
        </div>
      </div>
      {/* Only the messages scroll. The reply box below stays in place. */}
      <ol className="grid min-h-0 flex-1 content-start gap-2 overflow-y-auto pr-1" aria-label="Messages">
        {visibleMessages.length === 0 && <li className="py-6 text-center text-sm text-muted-foreground">This conversation is cleared on this device.</li>}
        {visibleMessages.map((message) => (
          <MessageBubble key={message.id} message={message} mine={message.pubkey === user?.pubkey} />
        ))}
      </ol>
      <div className="shrink-0">
      {/* Fans reply through the paid composer, so the block rule applies. Creators reply freely. */}
      {isFan ? <MessageCreatorPanel pubkey={thread.peer} /> : (
        <div className="grid gap-2">
          <Textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={2000}
            rows={3}
            placeholder="Write a reply…"
            aria-label="Reply"
          />
          <div className="flex justify-end">
            <Button onClick={() => void reply()} disabled={busy || !text.trim()}>
              {busy ? <Loader2 className="spin" size={14} /> : <Send size={14} />} Reply
            </Button>
          </div>
        </div>
      )}
      </div>
    </section>
  );
}

function MessageBubble({ message, mine }: { message: ChatRumor; mine: boolean }) {
  return (
    <li className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
      <p className={`max-w-[80%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm ${mine ? 'bg-primary text-primary-foreground' : 'bg-muted'}`}>
        {message.content}
        <span className="mt-1 block text-[10px] opacity-70">{new Date(message.created_at * 1000).toLocaleString()}</span>
      </p>
    </li>
  );
}

export default MessagesPage;
