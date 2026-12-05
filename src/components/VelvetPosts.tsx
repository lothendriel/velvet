import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';
import { nip19 } from 'nostr-tools';
import { ArrowRight, Eye, Image, ImagePlus, Link2, LockKeyhole, MessageCircle, Radio, Smile, Trash2, Unlock, Video, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuthor } from '@/hooks/useAuthor';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { useUploadFile } from '@/hooks/useUploadFile';
import { useInvalidateReactions, useVelvetReactions } from '@/hooks/useVelvetReactions';
import { ProfileAvatar } from '@/components/ProfileAvatar';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import {
  MAX_PRICE_SATS,
  VELVET_POST_KIND,
  VELVET_VAULT_KIND,
  buildVaultTags,
  buildRemovalTags,
  buildVelvetPostTags,
  isRemovedPost,
  mediaFromUrl,
  type VelvetSection,
  isVelvetPost,
  openLockedContent,
  openVault,
  parseVelvetPost,
  sealLockedPost,
  type LockedPayload,
  type VelvetMedia,
  type VelvetPost,
  type VelvetPostAccess,
} from '@/lib/velvetPosts';
import { VELVET_GRANT_KIND } from '@/lib/velvetUnlock';
import { keyFromBase64 } from '@/lib/velvetCrypto';
import { UnlockButton, useGrantIssuer } from '@/components/VelvetUnlock';
import { ReportButton } from '@/components/ReportButton';
import { TipButton } from '@/components/VelvetTips';
import { useVelvetHidden } from '@/hooks/useVelvetHidden';

const MAX_BODY = 5000;

/** A small curated set of emoji. Kept local so no extra dependency is needed. */
const EMOJI = [
  '😀', '😉', '😍', '🥰', '😘', '😏', '😜', '🤭', '🔥', '💋',
  '💦', '🍑', '🍆', '😈', '🥵', '😮', '🤍', '💜', '✨', '🌙',
  '🌹', '🍷', '🥂', '💎', '👑', '🎀', '📸', '🎥', '🔞', '👀',
];

export type ViewerNostr = ReturnType<typeof useNostr>['nostr'];
export type Viewer = ReturnType<typeof useCurrentUser>['user'];

/** Keep only the newest version of each post (per author + d tag) from raw events. */
function newestPostEvents(events: NostrEvent[]): NostrEvent[] {
  const latest = new Map<string, NostrEvent>();
  for (const event of events) {
    if (!isVelvetPost(event)) continue;
    const d = event.tags.find(([name]) => name === 'd')?.[1] ?? '';
    const key = `${event.pubkey}:${d}`;
    const previous = latest.get(key);
    if (!previous || event.created_at > previous.created_at) latest.set(key, event);
  }
  return Array.from(latest.values());
}

/**
 * The viewer's content key for a post, if they have one. The author can always
 * recover it from their vault. Other viewers get it only from a grant addressed
 * to them (kind 7963), which the author publishes after payment.
 */
async function fetchContentKey(
  nostr: ViewerNostr,
  viewer: Viewer,
  post: VelvetPost,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (!viewer) return undefined;
  if (viewer.pubkey === post.event.pubkey) {
    const [vault] = await nostr.query([{ kinds: [VELVET_VAULT_KIND], authors: [viewer.pubkey], '#d': [post.id], limit: 1 }], { signal });
    if (!vault) return undefined;
    return openVault(viewer.signer, viewer.pubkey, vault.content);
  }
  const [grant] = await nostr.query([{
    kinds: [VELVET_GRANT_KIND],
    authors: [post.event.pubkey],
    '#p': [viewer.pubkey],
    '#a': [post.address],
    limit: 1,
  }], { signal });
  if (!grant || !viewer.signer.nip44) return undefined;
  try {
    const key = await viewer.signer.nip44.decrypt(grant.pubkey, grant.content);
    return keyFromBase64(key) ? key : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Load Velvet posts from relays. Free posts are returned in full. Locked posts
 * are returned with their body hidden, and are decrypted only for a viewer who
 * holds the content key.
 */
export async function loadVelvetPosts(
  nostr: ViewerNostr,
  filter: { authors?: string[]; limit: number },
  signal: AbortSignal,
  viewer: Viewer,
): Promise<VelvetPost[]> {
  const events = await nostr.query([{ kinds: [VELVET_POST_KIND], ...filter }], { signal });
  const posts: VelvetPost[] = [];
  for (const event of newestPostEvents(events)) {
    if (isRemovedPost(event)) continue;
    const parsed = parseVelvetPost(event);
    if (!parsed) continue;
    if (parsed.access === 'locked') {
      const key = await fetchContentKey(nostr, viewer, parsed, signal).catch(() => undefined);
      if (key) {
        const payload = await openLockedContent(key, event.content);
        if (payload) {
          parsed.body = payload.body;
          parsed.media = payload.media;
        }
      }
    }
    posts.push(parsed);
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

/**
 * Full-size view of one unlocked image. Opens from a revealed thumbnail. Only https URLs are shown.
 */
function Lightbox({ src, onClose }: { src?: string; onClose: () => void }) {
  const safe = src?.startsWith('https://') ? src : undefined;
  return (
    <Dialog open={Boolean(safe)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[95dvh] max-w-[95vw] border-0 bg-transparent p-0 shadow-none sm:max-w-[95vw]">
        <DialogTitle className="sr-only">Image</DialogTitle>
        {safe && <img src={safe} alt="" referrerPolicy="no-referrer" className="mx-auto max-h-[92dvh] w-auto max-w-full rounded-lg object-contain" />}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Photos and videos on a creator page, as one grid of small cards. Each card is one post:
 * a free card shows its media (images open in the lightbox), and a locked card shows the lock
 * panel with the existing unlock button. Full post details and reactions stay on the post cards.
 */
function VelvetMediaCards({ posts }: { posts: VelvetPost[] }) {
  return (
    <ul className="velvet-card-grid" aria-label="Media">
      {posts.map((post) => <li key={post.event.id}><VelvetMediaCard post={post} /></li>)}
    </ul>
  );
}

function VelvetMediaCard({ post }: { post: VelvetPost }) {
  const [revealed, setRevealed] = useState(false);
  const [openImage, setOpenImage] = useState<string | undefined>();
  const unlocked = post.body !== undefined || post.access === 'free';
  const item = post.media?.find((entry) => entry.url.startsWith('https://'));
  const isVideo = Boolean(item?.mime?.startsWith('video/'));
  const isLocked = post.access === 'locked' && !unlocked;

  return (
    <article className="velvet-card">
      <div className="velvet-card-media">
        {isLocked ? (
          <div className="velvet-card-locked">
            <LockKeyhole size={18} />
            <strong>{post.priceSats?.toLocaleString()} sats</strong>
          </div>
        ) : item ? (
          <>
            <div className={revealed ? '' : 'velvet-media-blurred'} aria-hidden={!revealed}>
              {isVideo
                ? <video src={item.url} controls={revealed} preload="metadata" className="velvet-card-img" />
                : (
                  <button type="button" disabled={!revealed} onClick={() => setOpenImage(item.url)} className="velvet-card-img-button cursor-zoom-in disabled:cursor-default" aria-label={post.title ? `Open ${post.title}` : 'Open image'}>
                    <img src={item.url} alt="" loading="lazy" referrerPolicy="no-referrer" className="velvet-card-img" />
                  </button>
                )}
            </div>
            {!revealed && (
              <button type="button" className="velvet-reveal velvet-card-reveal" onClick={() => setRevealed(true)}>
                <Eye size={14} /> Show
              </button>
            )}
          </>
        ) : (
          <div className="velvet-card-locked"><Image size={18} /></div>
        )}
      </div>
      <div className="velvet-card-body">
        <span className="velvet-card-title">{post.title || (post.section === 'photos' ? 'Photo' : 'Video')}</span>
        <span className="velvet-card-meta">
          <span className="velvet-post-badge velvet-post-badge-nsfw">18+</span>
          {post.access === 'free' ? <span className="velvet-post-badge velvet-post-badge-free">Free</span> : <span className="velvet-post-badge velvet-post-badge-locked"><LockKeyhole size={11} /> {post.priceSats?.toLocaleString()} sats</span>}
        </span>
        {isLocked && <UnlockButton post={post} />}
      </div>
      <Lightbox src={openImage} onClose={() => setOpenImage(undefined)} />
    </article>
  );
}


/** Media is blurred by default because every Velvet post is NSFW. */
function MediaGrid({ media }: { media: VelvetMedia[] }) {
  const [revealed, setRevealed] = useState(false);
  const [openImage, setOpenImage] = useState<string | undefined>();
  if (media.length === 0) return null;
  return (
    <div className="velvet-media-wrap">
      <div className={`velvet-media-grid ${revealed ? '' : 'velvet-media-blurred'}`} aria-hidden={!revealed}>
        {media.map((item) => item.mime?.startsWith('video/')
          ? <video key={item.url} src={item.url} controls={revealed} preload="metadata" className="velvet-media-item" />
          : (
            <button
              key={item.url}
              type="button"
              disabled={!revealed}
              onClick={() => setOpenImage(item.url)}
              className="cursor-zoom-in rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-default"
              aria-label="Open image"
            >
              <img src={item.url} alt="" loading="lazy" referrerPolicy="no-referrer" className="velvet-media-item" />
            </button>
          ))}
      </div>
      <Lightbox src={openImage} onClose={() => setOpenImage(undefined)} />
      {!revealed && (
        <button type="button" className="velvet-reveal" onClick={() => setRevealed(true)}>
          <Eye size={15} /> Show adult media
        </button>
      )}
    </div>
  );
}

/** Reply and reaction actions. Only logged-in users can use them; Velvet only allows replies and reactions from regular users. */
function PostActions({ post, isAuthor }: { post: VelvetPost; isAuthor: boolean }) {
  const { user } = useCurrentUser();
  const { mutateAsync: publish, isPending } = useNostrPublish();
  const queryClient = useQueryClient();
  const [replying, setReplying] = useState(false);
  const [reply, setReply] = useState('');
  const [message, setMessage] = useState('');
  const reactions = useVelvetReactions(post.event.id, post.event.pubkey);
  const invalidateReactions = useInvalidateReactions();
  const counts = reactions.data?.counts ?? {};
  const mine = reactions.data?.mine ?? new Set<string>();

  // Simple reactions, published as standard NIP-25 kind 7 events with the emoji as content.
  const REACTIONS: { emoji: string; label: string }[] = [
    { emoji: '❤️', label: 'Heart' },
    { emoji: '😄', label: 'Smile' },
    { emoji: '🍆', label: 'Eggplant' },
  ];

  const react = async (emoji: string) => {
    if (!user || mine.has(emoji)) return;
    setMessage('');
    try {
      await publish({ kind: 7, content: emoji, tags: [['e', post.event.id], ['p', post.event.pubkey], ['a', post.address], ['k', String(VELVET_POST_KIND)]] });
      // Refresh from relays so the count and the "reacted" state come from the same source a refresh would use.
      await invalidateReactions(post.event.id);
    } catch {
      setMessage('Reaction did not publish. Check your relay connection.');
    }
  };

  const sendReply = async () => {
    const text = reply.trim();
    if (!user || !text) return;
    setMessage('');
    try {
      await publish({
        kind: 1111,
        content: text,
        tags: [
          ['A', post.address, '', post.event.pubkey],
          ['K', String(VELVET_POST_KIND)],
          ['P', post.event.pubkey],
          ['a', post.address, '', post.event.pubkey],
          ['e', post.event.id, '', post.event.pubkey],
          ['k', String(VELVET_POST_KIND)],
          ['p', post.event.pubkey],
          ['content-warning', 'NSFW: adult content'],
        ],
      });
      setReply('');
      setReplying(false);
      await queryClient.invalidateQueries({ queryKey: ['velvet-replies', post.address] });
    } catch {
      setMessage('Reply did not publish. Check your relay connection.');
    }
  };

  if (!user) return null;

  return (
    <div className="velvet-post-actions">
      <div className="velvet-action-row">
        <div className="velvet-reactions" role="group" aria-label="React to this post">
          {REACTIONS.map(({ emoji, label }) => {
            const done = mine.has(emoji);
            const count = counts[emoji] ?? 0;
            return (
              <button
                key={emoji}
                type="button"
                className={`velvet-reaction ${done ? 'velvet-reaction-active' : ''}`}
                onClick={() => void react(emoji)}
                disabled={done || isPending || reactions.isPending}
                aria-label={`${label} reaction, ${count} ${count === 1 ? 'person' : 'people'}${done ? ', you reacted' : ''}`}
                aria-pressed={done}
              >
                <span aria-hidden="true">{emoji}</span>
                <span className="velvet-reaction-count" aria-hidden="true">{count}</span>
              </button>
            );
          })}
        </div>
        <div className="velvet-action-end">
          <button type="button" className="velvet-action" onClick={() => setReplying((open) => !open)} aria-expanded={replying} aria-label="Reply to this post">
            <MessageCircle size={14} /> Reply
          </button>
          {!isAuthor && user && <TipButton pubkey={post.event.pubkey} className="velvet-action" />}
          {!isAuthor && user && <ReportButton targetType="post" targetRef={post.address} />}
        </div>
      </div>
      {replying && (
        <div className="velvet-reply-box">
          <label className="velvet-field">
            <span className="visually-hidden">Your reply</span>
            <textarea value={reply} maxLength={2000} rows={2} onChange={(event) => setReply(event.target.value)} placeholder="Write a reply…" />
          </label>
          <div className="velvet-composer-actions">
            <button type="button" className="primary-button" disabled={!reply.trim() || isPending} onClick={() => void sendReply()}>Reply</button>
          </div>
        </div>
      )}
      {message && <p className="error-message" role="alert">{message}</p>}
    </div>
  );
}

/**
 * Lets the creator remove a photo or video from Velvet. This publishes a removal
 * marker with the same `d`, so the item disappears here. The original Nostr events
 * are not deleted, and other clients may still show them.
 */
function RemoveMediaButton({ post }: { post: VelvetPost }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const { mutateAsync: publish, isPending } = useNostrPublish();
  const queryClient = useQueryClient();

  const remove = async () => {
    setMessage('');
    try {
      await publish({ kind: VELVET_POST_KIND, content: '', tags: buildRemovalTags({ id: post.id, section: post.section }) });
      await queryClient.invalidateQueries({ queryKey: ['velvet-creator-posts', post.event.pubkey] });
      await queryClient.invalidateQueries({ queryKey: ['velvet-home-feed'] });
      setOpen(false);
    } catch {
      setMessage('Removal did not publish. Check your relay connection and try again.');
    }
  };

  const noun = post.section === 'photos' ? 'photo' : 'video';

  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!isPending) setOpen(next); }}>
      <AlertDialogTrigger asChild>
        <button type="button" className="velvet-action velvet-action-danger" aria-label={`Remove this ${noun} from Velvet`}>
          <Trash2 size={14} /> Remove from Velvet
        </button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove this {noun} from Velvet?</AlertDialogTitle>
          <AlertDialogDescription>
            It will stop showing on your Velvet profile and in the feed. The original post stays on Nostr, and other apps may still show it. This cannot be undone from Velvet.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {message && <p className="error-message" role="alert">{message}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={isPending} onClick={(event) => { event.preventDefault(); void remove(); }}>
            {isPending ? 'Removing…' : `Remove ${noun}`}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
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
  const unlocked = post.body !== undefined;

  return (
    <article className="creator-post-card velvet-post-card">
      {showAuthor && (
        <div className="velvet-post-author">
          <ProfileAvatar className="velvet-post-avatar" src={authorPicture} name={authorName} />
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
      {post.access === 'locked' && !unlocked ? (
        <div className="velvet-post-locked">
          <LockKeyhole size={18} />
          <strong>Locked post · {post.priceSats?.toLocaleString()} sats</strong>
          <span>{isAuthor ? 'We could not open this post with your key.' : 'Pay to unlock. Only paying fans can read this post.'}</span>
        </div>
      ) : (
        <>
          {post.access === 'locked' && isAuthor && <span className="velvet-post-badge velvet-post-badge-open"><Unlock size={12} /> Visible to you as the author</span>}
          {post.body && <p className="velvet-post-body">{post.body}</p>}
          <MediaGrid media={post.media ?? []} />
        </>
      )}
      {post.access === 'locked' && !unlocked && !isAuthor && <UnlockButton post={post} />}
      {isAuthor && post.section !== 'posts' && <div className="velvet-post-actions"><div className="velvet-action-row"><RemoveMediaButton post={post} /></div></div>}
      <PostActions post={post} isAuthor={isAuthor} />
    </article>
  );
}

/** Composer for creators: publish a free or locked post with media, a price, and emoji. */
const SECTION_COPY: Record<VelvetSection, { noun: string; accept: string; fileLabel: string }> = {
  posts: { noun: 'post', accept: 'image/*,video/*', fileLabel: 'Add photo or video' },
  photos: { noun: 'photo', accept: 'image/*', fileLabel: 'Add photos' },
  videos: { noun: 'video', accept: 'video/*', fileLabel: 'Add video' },
};

function VelvetPostComposer({ pubkey, section = 'posts' }: { pubkey: string; section?: VelvetSection }) {
  const { user } = useCurrentUser();
  const copy = SECTION_COPY[section];
  const isGallery = section !== 'posts';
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
  const [urlOpen, setUrlOpen] = useState(false);
  const [mediaUrl, setMediaUrl] = useState('');
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!user || user.pubkey !== pubkey) return null;

  const price = Number(priceInput);
  const priceValid = Number.isInteger(price) && price > 0 && price <= MAX_PRICE_SATS;
  // Gallery items need at least one file. Regular posts need text or a file.
  const hasContent = isGallery ? media.length > 0 : Boolean(body.trim()) || media.length > 0;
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

  const parsedUrl = isGallery && mediaUrl.trim() ? mediaFromUrl(mediaUrl, section) : undefined;
  const mediaUrlValid = parsedUrl !== undefined && typeof parsedUrl !== 'string';

  const addMediaUrl = () => {
    setMessage('');
    if (!mediaUrl.trim() || !isGallery) return;
    const result = mediaFromUrl(mediaUrl, section as 'photos' | 'videos');
    if (typeof result === 'string') {
      setMessage(result);
      return;
    }
    if (media.some((item) => item.url === result.url)) {
      setMessage('That link is already added.');
      return;
    }
    setMedia((current) => [...current, result]);
    setMediaUrl('');
    setUrlOpen(false);
  };

  const addMedia = async (file: File) => {
    setMessage('');
    if (isGallery && !file.type.startsWith(section === 'photos' ? 'image/' : 'video/')) {
      setMessage(`Choose ${section === 'photos' ? 'an image' : 'a video'} for this gallery.`);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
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
    if (!canPublish || !user.signer.nip44) return;
    setMessage('');
    try {
      const id = crypto.randomUUID();
      const trimmed = body.trim();
      const tags = buildVelvetPostTags({ id, title: title.trim(), access, priceSats: price, media, section });
      if (access === 'free') {
        await publish({ kind: VELVET_POST_KIND, content: trimmed, tags });
      } else {
        // Locked: the body and media are encrypted with a per-post key. The key goes into
        // the author's private vault, so it can be recovered and used for grants later.
        const payload: LockedPayload = { body: trimmed, media };
        const sealed = await sealLockedPost(user.signer, user.pubkey, payload);
        await publish({ kind: VELVET_VAULT_KIND, content: sealed.vault, tags: buildVaultTags(id) });
        await publish({ kind: VELVET_POST_KIND, content: sealed.content, tags });
      }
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
        <span className="eyebrow">{isGallery ? `NEW ${copy.noun.toUpperCase()} · 18+` : 'NEW POST · 18+'}</span>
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
        <span>{isGallery ? <>Caption <small>(optional)</small></> : 'Post'}</span>
        <textarea ref={bodyRef} value={body} maxLength={MAX_BODY} rows={isGallery ? 2 : 4} onChange={(event) => setBody(event.target.value)} placeholder={isGallery ? 'Say something about this set.' : access === 'free' ? 'Share with everyone.' : 'Only paying fans will be able to read this.'} aria-label={isGallery ? 'Caption' : 'Post text'} />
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
          <button type="button" className="icon-button" aria-label={copy.fileLabel} title="Some media servers prohibit adult content, and any server can remove files. Keep your own copy." disabled={!user || isUploading} onClick={() => fileInputRef.current?.click()}>
            {section === 'videos' ? <Video size={18} /> : <ImagePlus size={18} />}
          </button>
          <input ref={fileInputRef} className="visually-hidden" type="file" accept={copy.accept} aria-label={copy.fileLabel} onChange={(event) => { const file = event.target.files?.[0]; if (file) void addMedia(file); }} />
          {isGallery && (
            <button type="button" className="icon-button" aria-label={`Add ${copy.noun} from a link`} aria-expanded={urlOpen} title="Use a file already hosted on your Blossom server" disabled={!user} onClick={() => setUrlOpen((open) => !open)}>
              <Link2 size={18} />
            </button>
          )}
          {isUploading && <span className="velvet-uploading">Uploading…</span>}
        </div>
        {isGallery && urlOpen && (
          <div className="velvet-url-add">
            <label className="velvet-field">
              <span>{section === 'photos' ? 'Photo' : 'Video'} link</span>
              <input type="url" inputMode="url" value={mediaUrl} onChange={(event) => setMediaUrl(event.target.value)} placeholder={`https://your-blossom-server/…${section === 'photos' ? '.jpg' : '.mp4'}`} aria-invalid={Boolean(mediaUrl.trim()) && !mediaUrlValid} aria-describedby="velvet-url-help" onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addMediaUrl(); } }} />
              <small id="velvet-url-help">Use an https link to a file on a Blossom server you trust. The file must end in a supported extension.</small>
            </label>
            <button type="button" className="secondary-button" disabled={!mediaUrl.trim() || isUploading} onClick={() => addMediaUrl()}>Add link</button>
          </div>
        )}
      </div>

      {media.length > 0 && (
        <ul className="velvet-attachments" aria-label="Attached media">
          {media.map((item, index) => (
            <li key={item.url} className="velvet-attachment">
              <span>{isGallery ? `${section === 'photos' ? 'Photo' : 'Video'} ${index + 1}` : `Media ${index + 1}`}{item.mime ? ` · ${item.mime}` : ''}</span>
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
          ? 'Every Velvet post is marked 18+ and its media is blurred until a viewer chooses to see it. Free text and media are public Nostr content.'
          : 'Every Velvet post is marked 18+. Locked text and media are encrypted with a per-post key, which only paying fans receive. Only the price is public.'}
      </p>
      {media.length > 0 && (
        <p className="velvet-server-warning" role="note">
          Your media is uploaded to the servers in your Media servers list. Some servers prohibit adult content and can remove files, so keep your own copy.
        </p>
      )}
      {message && <p className="error-message" role="alert">{message}</p>}
      <div className="velvet-composer-actions">
        <button className="primary-button" disabled={!canPublish} onClick={() => void submit()}>
          {isPending ? 'Publishing…' : `Publish ${access} ${copy.noun}`} <ArrowRight size={15} />
        </button>
      </div>
    </section>
  );
}

/**
 * Creator profile section that lists posts for one profile section: regular posts,
 * photos, or videos. `canPost` must be true only for the owner's published creator
 * status. Regular users never see a composer.
 */
export function VelvetPostsSection({ pubkey, displayName, canPost, section = 'posts' }: { pubkey: string; displayName: string; canPost: boolean; section?: VelvetSection }) {
  const { user } = useCurrentUser();
  const isAuthor = user?.pubkey === pubkey;
  const postsQuery = useCreatorPosts(pubkey);
  const allPosts = postsQuery.data ?? [];
  const ownLockedPosts = allPosts.filter((post) => post.access === 'locked');
  // The owner's client issues access grants for paid fans, across every section.
  // Only runs for the owner's own published creator profile.
  useGrantIssuer(isAuthor && canPost ? pubkey : undefined, ownLockedPosts);

  const hidden = useVelvetHidden();
  const posts = allPosts.filter((post) => post.section === section && !hidden.data?.posts.has(post.address) && !hidden.data?.profiles.has(pubkey));
  const copy = SECTION_COPY[section];
  const heading = section === 'posts' ? { eyebrow: 'POSTS', title: `From ${displayName}` }
    : section === 'photos' ? { eyebrow: 'IMAGE GALLERY', title: 'Photos' }
    : { eyebrow: 'VIDEO GALLERY', title: 'Videos' };
  const emptyIcon = section === 'videos' ? <Video size={20} /> : section === 'photos' ? <Image size={20} /> : <Radio size={20} />;

  return (
    <section className="profile-section" id={section === 'posts' ? 'posts' : section === 'photos' ? 'gallery' : 'videos'}>
      <div className="profile-section-heading">
        <div><span className="eyebrow">{heading.eyebrow}</span><h2>{heading.title}</h2></div>
      </div>
      {isAuthor && canPost && <VelvetPostComposer key={section} pubkey={pubkey} section={section} />}
      {isAuthor && canPost && section === 'posts' && <p className="velvet-composer-note">Media servers are managed in <Link to="/settings">Settings</Link>.</p>}
      {postsQuery.isPending ? <div className="profile-card-skeleton" /> : posts.length > 0 ? (
        <>
          {section === 'posts'
            ? <div className="creator-post-list">{posts.map((post) => <VelvetPostCard key={post.event.id} post={post} />)}</div>
            : <VelvetMediaCards posts={posts} />}
        </>
      ) : (
        <div className="profile-empty">{emptyIcon}<strong>{section === 'posts' ? 'No posts yet' : `No ${copy.noun}s yet`}</strong><span>{isAuthor ? (section === 'posts' ? 'Publish a free or locked post above.' : `Add a ${copy.noun} above. Set it free or locked with a price.`) : section === 'posts' ? 'Posts from this creator will appear here.' : `${heading.title} from this creator will appear here.`}</span></div>
      )}
    </section>
  );
}
