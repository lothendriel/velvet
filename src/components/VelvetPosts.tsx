import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import { ArrowRight, LockKeyhole, Radio, Unlock } from 'lucide-react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import {
  VELVET_POST_KIND,
  buildVelvetPostTags,
  decryptLockedBody,
  encryptLockedBody,
  parseVelvetPost,
  type VelvetPost,
  type VelvetPostAccess,
} from '@/lib/velvetPosts';

const MAX_BODY = 5000;

/** Fetch the author's Velvet posts and decrypt locked bodies the viewer is allowed to read. */
function useCreatorPosts(pubkey: string, viewerPubkey: string | undefined) {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  return useQuery({
    queryKey: ['velvet-creator-posts', pubkey, viewerPubkey ?? ''],
    queryFn: async ({ signal }) => {
      const events = await nostr.query([{ kinds: [VELVET_POST_KIND], authors: [pubkey], limit: 50 }], { signal });
      const latest = new Map<string, (typeof events)[number]>();
      for (const event of events) {
        if (event.pubkey !== pubkey) continue;
        const d = event.tags.find(([name]) => name === 'd')?.[1];
        if (!d) continue;
        const previous = latest.get(d);
        if (!previous || event.created_at > previous.created_at) latest.set(d, event);
      }
      const posts: VelvetPost[] = [];
      for (const event of latest.values()) {
        const parsed = parseVelvetPost(event);
        if (!parsed) continue;
        // Only the author can decrypt locked bodies at this stage (no subscriber key delivery yet).
        if (parsed.access === 'locked' && user?.pubkey === pubkey && user.signer.nip44) {
          try {
            parsed.body = await decryptLockedBody(user.signer, pubkey, event.content);
          } catch {
            parsed.body = undefined;
          }
        }
        posts.push(parsed);
      }
      return posts.sort((a, b) => b.createdAt - a.createdAt);
    },
    staleTime: 30_000,
  });
}

function PostCardBody({ post, isAuthor }: { post: VelvetPost; isAuthor: boolean }) {
  if (post.access === 'free' || post.body !== undefined) {
    return (
      <>
        {post.access === 'locked' && <span className="velvet-post-badge velvet-post-badge-open"><Unlock size={12} /> Locked · visible to you</span>}
        <p className="velvet-post-body">{post.body}</p>
      </>
    );
  }
  return (
    <div className="velvet-post-locked">
      <LockKeyhole size={18} />
      <strong>Locked post</strong>
      <span>{isAuthor ? 'We could not decrypt this post with your signer.' : 'Subscribe or unlock to read this post.'}</span>
    </div>
  );
}

/** Composer for creators: publish a free or locked post. */
function VelvetPostComposer({ pubkey }: { pubkey: string }) {
  const { user } = useCurrentUser();
  const queryClient = useQueryClient();
  const { mutateAsync: publish, isPending } = useNostrPublish();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [access, setAccess] = useState<VelvetPostAccess>('free');
  const [message, setMessage] = useState('');

  if (!user || user.pubkey !== pubkey) return null;

  const submit = async () => {
    const trimmed = body.trim();
    if (!trimmed) return;
    setMessage('');
    try {
      const id = crypto.randomUUID();
      const content = access === 'free' ? trimmed : await encryptLockedBody(user.signer, user.pubkey, trimmed);
      await publish({
        kind: VELVET_POST_KIND,
        content,
        tags: buildVelvetPostTags({ id, title: title.trim(), access }),
      });
      setBody('');
      setTitle('');
      await queryClient.invalidateQueries({ queryKey: ['velvet-creator-posts', pubkey] });
    } catch (error) {
      setMessage(error instanceof Error && error.message.includes('NIP-44')
        ? error.message
        : 'Post did not publish. Check your signer and relay connection, then try again.');
    }
  };

  return (
    <section className="velvet-composer" aria-label="Write a creator post">
      <div className="velvet-composer-head">
        <span className="eyebrow">NEW POST</span>
        <div className="velvet-access-toggle" role="radiogroup" aria-label="Post access">
          <button type="button" role="radio" aria-checked={access === 'free'} className={access === 'free' ? 'secondary-button selected' : 'secondary-button'} onClick={() => setAccess('free')}>Free</button>
          <button type="button" role="radio" aria-checked={access === 'locked'} className={access === 'locked' ? 'secondary-button selected' : 'secondary-button'} onClick={() => setAccess('locked')}><LockKeyhole size={13} /> Locked</button>
        </div>
      </div>
      <label className="velvet-field">
        <span>Title <small>(optional)</small></span>
        <input value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} placeholder="A short headline" />
      </label>
      <label className="velvet-field">
        <span>Post</span>
        <textarea value={body} maxLength={MAX_BODY} rows={4} onChange={(event) => setBody(event.target.value)} placeholder={access === 'free' ? 'Share with everyone.' : 'Only paying fans will be able to read this.'} />
      </label>
      <p className="velvet-composer-note">
        {access === 'free'
          ? 'Free posts are public Nostr events anyone can read.'
          : 'Locked posts are encrypted with your Nostr key. Fans can read them only after unlocking, which will be added with payments.'}
      </p>
      {message && <p className="error-message" role="alert">{message}</p>}
      <div className="velvet-composer-actions">
        <button className="primary-button" disabled={!body.trim() || isPending} onClick={() => void submit()}>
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
  const postsQuery = useCreatorPosts(pubkey, user?.pubkey);

  return (
    <section className="profile-section" id="posts">
      <div className="profile-section-heading">
        <div><span className="eyebrow">POSTS</span><h2>From {displayName}</h2></div>
      </div>
      {isAuthor && <VelvetPostComposer pubkey={pubkey} />}
      {postsQuery.isPending ? <div className="profile-card-skeleton" /> : postsQuery.data && postsQuery.data.length > 0 ? (
        <div className="creator-post-list">
          {postsQuery.data.map((post) => (
            <article className="creator-post-card velvet-post-card" key={post.event.id}>
              <div className="velvet-post-meta">
                <span className="eyebrow">{new Date(post.createdAt * 1000).toLocaleDateString()}</span>
                <span className={`velvet-post-badge ${post.access === 'free' ? 'velvet-post-badge-free' : 'velvet-post-badge-locked'}`}>
                  {post.access === 'free' ? 'Free' : <><LockKeyhole size={11} /> Locked</>}
                </span>
              </div>
              {post.title && <h3 className="velvet-post-title">{post.title}</h3>}
              <PostCardBody post={post} isAuthor={isAuthor} />
            </article>
          ))}
        </div>
      ) : (
        <div className="profile-empty"><Radio size={20} /><strong>No posts yet</strong><span>{isAuthor ? 'Publish a free or locked post above.' : 'Posts from this creator will appear here.'}</span></div>
      )}
    </section>
  );
}
