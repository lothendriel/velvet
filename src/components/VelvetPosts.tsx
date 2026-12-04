import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';
import { nip19 } from 'nostr-tools';
import { ArrowRight, Eye, ImagePlus, LockKeyhole, Radio, Smile, Unlock, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuthor } from '@/hooks/useAuthor';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { useUploadFile } from '@/hooks/useUploadFile';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  MAX_PRICE_SATS,
  VELVET_POST_KIND,
  buildVelvetPostTags,
  decryptLockedPayload,
  encryptLockedPayload,
  isVelvetPost,
  parseVelvetPost,
  type VelvetMedia,
  type VelvetPost,
  type VelvetPostAccess,
} from '@/lib/velvetPosts';

const MAX_BODY = 5000;

/** A small curated set of emoji. Kept local so no extra dependency is needed. */
const EMOJI = [
  '😀', '😉', '😍', '🥰', '😘', '😏', '😜', '🤭', '🔥', '💋',
  '💦', '🍑', '🍆', '😈', '🥵', '😮', '🤍', '💜', '✨', '🌙',
  '🌹', '🍷', '🥂', '💎', '👑', '🎀', '📸', '🎥', '🔞', '👀',
];

/**
 * Load Velvet posts from relays. Only kind 35421 events that pass validation are
 * kept, and only the newest version of each post (per author + d tag) is returned.
 * Locked payloads are decrypted only for the author, since subscriber key delivery
 * is not built yet.
 */
async function loadVelvetPosts(
  nostr: ReturnType<typeof useNostr>['nostr'],
  filter: { authors?: string[]; limit: number },
  signal: AbortSignal,
  viewer: ReturnType<typeof useCurrentUser>['user'],
): Promise<VelvetPost[]> {
  const events = await nostr.query([{ kinds: [VELVET_POST_KIND], ...filter }], { signal });
  const latest = new Map<string, NostrEvent>();
  for (const event of events) {
    if (!isVelvetPost(event)) continue;
    const d = event.tags.find(([name]) => name === 'd')?.[1] ?? '';
    const key = `${event.pubkey}:${d}`;
    const previous = latest.get(key);
    if (!previous || event.created_at > previous.created_at) latest.set(key, event);
  }

  const posts: VelvetPost[] = [];
  for (const event of latest.values()) {
    let decrypted;
    const isOwn = viewer?.pubkey === event.pubkey;
    if (isOwn && viewer?.signer.nip44 && event.tags.some(([name, value]) => name === 'access' && value === 'locked')) {
      try {
        decrypted = await decryptLockedPayload(viewer.signer, event.pubkey, event.content);
      } catch {
        decrypted = undefined;
      }
    }
    const parsed = parseVelvetPost(event, decrypted);
    if (parsed) posts.push(parsed);
  }
  return posts.sort((a, b) => b.createdAt - a.createdAt);
}

/** Posts from one creator, for the creator profile. */
function useCreatorPosts(pubkey: string) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  return useQuery({
    queryKey: ['velvet-creator-posts', pubkey, user?.pubkey ?? ''],
    queryFn: ({ signal }) => loadVelvetPosts(nostr, { authors: [pubkey], limit: 50 }, signal, user),
    staleTime: 30_000,
  });
}

/** Latest Velvet posts across the network, for the home feed. */
export function useVelvetFeed() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  return useQuery({
    queryKey: ['velvet-home-feed', user?.pubkey ?? ''],
    queryFn: ({ signal }) => loadVelvetPosts(nostr, { limit: 60 }, signal, user),
    staleTime: 30_000,
    retry: 1,
  });
}

/** Media is blurred by default because every Velvet post is NSFW. */
function MediaGrid({ media }: { media: VelvetMedia[] }) {
  const [revealed, setRevealed] = useState(false);
  if (media.length === 0) return null;
  return (
    <div className="velvet-media-wrap">
      <div className={`velvet-media-grid ${revealed ? '' : 'velvet-media-blurred'}`} aria-hidden={!revealed}>
        {media.map((item) => item.mime?.startsWith('video/')
          ? <video key={item.url} src={item.url} controls={revealed} preload="metadata" className="velvet-media-item" />
          : <img key={item.url} src={item.url} alt="" loading="lazy" referrerPolicy="no-referrer" className="velvet-media-item" />)}
      </div>
      {!revealed && (
        <button type="button" className="velvet-reveal" onClick={() => setRevealed(true)}>
          <Eye size={15} /> Show adult media
        </button>
      )}
    </div>
  );
}

/** One Velvet post card. Used on the home feed and on creator profiles. */
export function VelvetPostCard({ post, showAuthor = false }: { post: VelvetPost; showAuthor?: boolean }) {
  const author = useAuthor(showAuthor ? post.event.pubkey : undefined);
  const { user } = useCurrentUser();
  const isAuthor = user?.pubkey === post.event.pubkey;
  const metadata = author.data?.metadata;
  const authorName = metadata?.display_name || metadata?.name || `${post.event.pubkey.slice(0, 8)}…${post.event.pubkey.slice(-6)}`;
  const authorPicture = metadata?.picture?.startsWith('https://') ? metadata.picture : undefined;
  const npub = nip19.npubEncode(post.event.pubkey);

  return (
    <article className="creator-post-card velvet-post-card">
      {showAuthor && (
        <div className="velvet-post-author">
          <Avatar className="velvet-post-avatar"><AvatarImage src={authorPicture} alt="" referrerPolicy="no-referrer" /><AvatarFallback>{authorName.slice(0, 1).toUpperCase()}</AvatarFallback></Avatar>
          <Link to={`/${npub}`}><strong>{authorName}</strong></Link>
        </div>
      )}
      <div className="velvet-post-meta">
        <span className="eyebrow">{new Date(post.createdAt * 1000).toLocaleDateString()}</span>
        <span className="velvet-badges">
          <span className="velvet-post-badge velvet-post-badge-nsfw">18+</span>
          <span className={`velvet-post-badge ${post.access === 'free' ? 'velvet-post-badge-free' : 'velvet-post-badge-locked'}`}>
            {post.access === 'free' ? 'Free' : <><LockKeyhole size={11} /> {post.priceSats?.toLocaleString()} sats</>}
          </span>
        </span>
      </div>
      {post.title && <h3 className="velvet-post-title">{post.title}</h3>}
      {post.body === undefined ? (
        <div className="velvet-post-locked">
          <LockKeyhole size={18} />
          <strong>Locked post · {post.priceSats?.toLocaleString()} sats</strong>
          <span>{isAuthor ? 'We could not decrypt this post with your signer.' : 'Unlock to read this post. Payments are coming next.'}</span>
        </div>
      ) : (
        <>
          {post.access === 'locked' && isAuthor && <span className="velvet-post-badge velvet-post-badge-open"><Unlock size={12} /> Visible to you as the author</span>}
          {post.body && <p className="velvet-post-body">{post.body}</p>}
          <MediaGrid media={post.media ?? []} />
        </>
      )}
    </article>
  );
}

/** Composer for creators: publish a free or locked post with media, a price, and emoji. */
function VelvetPostComposer({ pubkey }: { pubkey: string }) {
  const { user } = useCurrentUser();
  const queryClient = useQueryClient();
  const { mutateAsync: publish, isPending } = useNostrPublish();
  const { mutateAsync: uploadFile, isPending: isUploading } = useUploadFile();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [access, setAccess] = useState<VelvetPostAccess>('free');
  const [priceInput, setPriceInput] = useState('');
  const [media, setMedia] = useState<VelvetMedia[]>([]);
  const [message, setMessage] = useState('');
  const [emojiOpen, setEmojiOpen] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!user || user.pubkey !== pubkey) return null;

  const price = Number(priceInput);
  const priceValid = Number.isInteger(price) && price > 0 && price <= MAX_PRICE_SATS;
  const hasContent = Boolean(body.trim()) || media.length > 0;
  const canPublish = hasContent && !isPending && !isUploading && (access === 'free' || priceValid);

  const insertEmoji = (emoji: string) => {
    const field = bodyRef.current;
    const start = field?.selectionStart ?? body.length;
    const end = field?.selectionEnd ?? body.length;
    const next = body.slice(0, start) + emoji + body.slice(end);
    setBody(next.slice(0, MAX_BODY));
    setEmojiOpen(false);
    requestAnimationFrame(() => {
      field?.focus();
      field?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  };

  const addMedia = async (file: File) => {
    setMessage('');
    try {
      const tags = await uploadFile(file);
      const url = tags.find(([name]) => name === 'url')?.[1];
      if (!url || !url.startsWith('https://')) throw new Error('Upload did not return a secure media URL');
      const mime = tags.find(([name]) => name === 'm')?.[1];
      const sha256 = tags.find(([name]) => name === 'x')?.[1];
      setMedia((current) => [...current, { url, mime, sha256 }]);
    } catch {
      setMessage('Upload didn’t finish. Check your Blossom server settings and try again.');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const submit = async () => {
    if (!canPublish) return;
    setMessage('');
    try {
      const id = crypto.randomUUID();
      const trimmed = body.trim();
      const tags = buildVelvetPostTags({ id, title: title.trim(), access, priceSats: price, media });
      const content = access === 'free'
        ? trimmed
        : await encryptLockedPayload(user.signer, user.pubkey, { body: trimmed, media });
      // buildVelvetPostTags adds public imeta only for free posts; locked media stays inside the encrypted payload.
      await publish({ kind: VELVET_POST_KIND, content, tags });
      setBody('');
      setTitle('');
      setPriceInput('');
      setMedia([]);
      await queryClient.invalidateQueries({ queryKey: ['velvet-creator-posts', pubkey] });
      await queryClient.invalidateQueries({ queryKey: ['velvet-home-feed'] });
    } catch (error) {
      setMessage(error instanceof Error && error.message.includes('NIP-44')
        ? error.message
        : 'Post did not publish. Check your signer and relay connection, then try again.');
    }
  };

  return (
    <section className="velvet-composer" aria-label="Write a creator post">
      <div className="velvet-composer-head">
        <span className="eyebrow">NEW POST · 18+</span>
        <div className="velvet-access-toggle" role="radiogroup" aria-label="Post access">
          <button type="button" role="radio" aria-checked={access === 'free'} className={access === 'free' ? 'secondary-button selected' : 'secondary-button'} onClick={() => setAccess('free')}>Free</button>
          <button type="button" role="radio" aria-checked={access === 'locked'} className={access === 'locked' ? 'secondary-button selected' : 'secondary-button'} onClick={() => setAccess('locked')}><LockKeyhole size={13} /> Locked</button>
        </div>
      </div>

      <label className="velvet-field">
        <span>Title <small>(optional)</small></span>
        <input value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} placeholder="A short headline" />
      </label>

      <div className="velvet-field">
        <span>Post</span>
        <textarea ref={bodyRef} value={body} maxLength={MAX_BODY} rows={4} onChange={(event) => setBody(event.target.value)} placeholder={access === 'free' ? 'Share with everyone.' : 'Only paying fans will be able to read this.'} aria-label="Post text" />
        <div className="velvet-tools">
          <Popover open={emojiOpen} onOpenChange={setEmojiOpen}>
            <PopoverTrigger asChild>
              <button type="button" className="icon-button" aria-label="Insert emoji"><Smile size={18} /></button>
            </PopoverTrigger>
            <PopoverContent className="velvet-emoji-panel" align="start">
              <div className="velvet-emoji-grid" role="listbox" aria-label="Emoji">
                {EMOJI.map((emoji) => (
                  <button key={emoji} type="button" role="option" aria-selected={false} className="velvet-emoji-button" aria-label={`Insert ${emoji}`} onClick={() => insertEmoji(emoji)}>{emoji}</button>
                ))}
              </div>
            </PopoverContent>
          </Popover>
          <button type="button" className="icon-button" aria-label="Add photo or video" title="Add photo or video" disabled={!user || isUploading} onClick={() => fileInputRef.current?.click()}>
            <ImagePlus size={18} />
          </button>
          <input ref={fileInputRef} className="visually-hidden" type="file" accept="image/*,video/*" aria-label="Choose post media" onChange={(event) => { const file = event.target.files?.[0]; if (file) void addMedia(file); }} />
          {isUploading && <span className="velvet-uploading">Uploading…</span>}
        </div>
      </div>

      {media.length > 0 && (
        <ul className="velvet-attachments" aria-label="Attached media">
          {media.map((item, index) => (
            <li key={item.url} className="velvet-attachment">
              <span>Media {index + 1}{item.mime ? ` · ${item.mime}` : ''}</span>
              <button type="button" className="icon-button" aria-label={`Remove media ${index + 1}`} onClick={() => setMedia((current) => current.filter((entry) => entry.url !== item.url))}><X size={14} /></button>
            </li>
          ))}
        </ul>
      )}

      {access === 'locked' && (
        <label className="velvet-field">
          <span>Price in sats</span>
          <input type="number" inputMode="numeric" min={1} max={MAX_PRICE_SATS} step={1} value={priceInput} onChange={(event) => setPriceInput(event.target.value)} placeholder="e.g. 2100" aria-invalid={priceInput !== '' && !priceValid} aria-describedby="velvet-price-help" />
          <small id="velvet-price-help">{priceInput !== '' && !priceValid ? `Enter a whole number from 1 to ${MAX_PRICE_SATS.toLocaleString()}.` : 'Fans pay this amount to unlock the post.'}</small>
        </label>
      )}

      <p className="velvet-composer-note">
        {access === 'free'
          ? 'Every Velvet post is marked 18+ and its media is blurred until a viewer chooses to see it. Text and media are public Nostr content.'
          : 'Every Velvet post is marked 18+. Locked text and media are encrypted with your Nostr key. Only the price is public. Fans can unlock after payment, which comes next.'}
      </p>
      {message && <p className="error-message" role="alert">{message}</p>}
      <div className="velvet-composer-actions">
        <button className="primary-button" disabled={!canPublish} onClick={() => void submit()}>
          {isPending ? 'Publishing…' : `Publish ${access} post`} <ArrowRight size={15} />
        </button>
      </div>
    </section>
  );
}

/** Creator profile section that lists free and locked posts. */
export function VelvetPostsSection({ pubkey, displayName }: { pubkey: string; displayName: string }) {
  const { user } = useCurrentUser();
  const isAuthor = user?.pubkey === pubkey;
  const postsQuery = useCreatorPosts(pubkey);

  return (
    <section className="profile-section" id="posts">
      <div className="profile-section-heading">
        <div><span className="eyebrow">POSTS</span><h2>From {displayName}</h2></div>
      </div>
      {isAuthor && <VelvetPostComposer pubkey={pubkey} />}
      {postsQuery.isPending ? <div className="profile-card-skeleton" /> : postsQuery.data && postsQuery.data.length > 0 ? (
        <div className="creator-post-list">
          {postsQuery.data.map((post) => <VelvetPostCard key={post.event.id} post={post} />)}
        </div>
      ) : (
        <div className="profile-empty"><Radio size={20} /><strong>No posts yet</strong><span>{isAuthor ? 'Publish a free or locked post above.' : 'Posts from this creator will appear here.'}</span></div>
      )}
    </section>
  );
}
