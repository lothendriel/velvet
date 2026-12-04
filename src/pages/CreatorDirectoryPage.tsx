import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, BadgeCheck, ShieldCheck, Users } from 'lucide-react';
import { nip19 } from 'nostr-tools';
import { Link } from 'react-router-dom';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { useVelvetHidden } from '@/hooks/useVelvetHidden';
import { useApprovedCreators } from '@/hooks/useApprovedCreators';

const CREATOR_LIST = 'velvet-adult-creators';
export function CreatorDirectoryPage() {
  const { nostr } = useNostr();
  const { user } = useCurrentUser();
  const hidden = useVelvetHidden();
  const approved = useApprovedCreators();
  const approvedSet = approved.data;
  const approvedKey = approvedSet ? Array.from(approvedSet).sort().join(',') : '';
  const directoryQuery = useQuery({
    queryKey: ['velvet-public-creators', approvedKey],
    queryFn: async ({ signal }) => {
      // Moderator approval (held by the Velvet API) decides who is listed. Relays only supply profile details.
      const approvedPubkeys = Array.from(approvedSet ?? []);
      if (!approvedPubkeys.length) return [];
      const members = approvedPubkeys.slice(0, 100);
      const metadataEvents = await nostr.query([{ kinds: [0], authors: members, limit: 100 }], { signal });
      const latestMetadata = new Map<string, NostrEvent>();
      for (const event of metadataEvents) {
        const previous = latestMetadata.get(event.pubkey);
        if (!previous || event.created_at > previous.created_at) latestMetadata.set(event.pubkey, event);
      }
      return members.map((pubkey) => ({ pubkey, event: latestMetadata.get(pubkey) }));
    },
    enabled: approved.isSuccess,
    staleTime: 60_000,
    retry: 1,
  });
  // Only moderator-approved creators, and not hidden profiles, appear in the directory.
  const visibleCreators = (directoryQuery.data ?? []).filter(({ pubkey }) => !hidden.data?.profiles.has(pubkey));

  const parseMetadata = (event: NostrEvent): Record<string, unknown> => {
    try {
      const content: unknown = JSON.parse(event.content);
      if (typeof content === 'object' && content !== null) return content as Record<string, unknown>;
    } catch {
      // Fall back to a short key when profile metadata is malformed.
    }
    return {};
  };


  return (
    <main className="profile-page velvet-app">
      <header className="profile-topbar"><Link className="profile-back" to="/"><ArrowLeft size={17} /> Velvet</Link><span className="profile-top-brand">Creator directory</span><span className="directory-top-actions">{user && <Link className="profile-home" to={`/${nip19.npubEncode(user.pubkey)}`}>My profile</Link>}</span></header>
      <div className="profile-content">
        <header className="directory-page-heading"><span className="eyebrow">A COMMUNITY BY CHOICE</span><h1>Meet the creators.</h1><p>People here chose to identify as adult creators on Nostr. Profiles are self-identified, not verified.</p></header>
        {!user && <div className="directory-optin-card"><div><strong>Creator in the adult industry?</strong><p>Sign in, open your profile, and opt in to appear in the public directory.</p></div><Link className="secondary-button" to="/">Join Velvet <ArrowRight size={14} /></Link></div>}
        {directoryQuery.isPending ? <div className="favorite-grid">{Array.from({ length: 4 }, (_, index) => <div className="creator-directory-skeleton" key={index} />)}</div> : directoryQuery.isError ? <div className="profile-empty"><Users size={20} /><strong>Couldn’t load creators</strong><span>Try again when your relays are available.</span><button className="secondary-button" onClick={() => void directoryQuery.refetch()}>Retry</button></div> : visibleCreators.length ? <div className="public-creator-grid">{visibleCreators.map(({ pubkey, event }) => {
          const profile = event ? parseMetadata(event) : {};
          const nameValue = profile.display_name || profile.name;
          const name = typeof nameValue === 'string' ? nameValue : `${pubkey.slice(0, 6)}…${pubkey.slice(-4)}`;
          const about = typeof profile.about === 'string' ? profile.about : '';
          const picture = typeof profile.picture === 'string' && profile.picture.startsWith('https://') ? profile.picture : undefined;
          return <Link className="public-creator-card" key={pubkey} to={`/${nip19.npubEncode(pubkey)}`}><Avatar className="public-creator-avatar"><AvatarImage src={picture} alt="" referrerPolicy="no-referrer" /><AvatarFallback>{name.slice(0, 1).toUpperCase()}</AvatarFallback></Avatar><span className="public-creator-copy"><strong>{name}</strong><small>{about || `npub:${pubkey.slice(0, 8)}…`}</small></span><span className="self-identified-badge"><BadgeCheck size={11} /> Self-identified</span><ArrowRight className="directory-card-arrow" size={16} /></Link>;
        })}</div> : <div className="profile-empty"><Users size={20} /><strong>No one has opted in yet</strong><span>Creators can opt in from their own Velvet profile.</span></div>}
        <div className="profile-disclaimer"><ShieldCheck size={15} /><span>This directory is discovery only. Listings are self-asserted—not age verification, identity verification, or endorsement. Favorites are managed on creator profiles and are public Nostr lists.</span></div>
      </div>
      <footer className="profile-footer"><Link to="/">Velvet</Link><span>Built on Nostr · Vibed with Shakespeare</span></footer>
    </main>
  );
}
