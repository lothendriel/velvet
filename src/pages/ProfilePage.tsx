import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import type { NostrEvent } from '@nostrify/nostrify';
import { useSeoMeta } from '@unhead/react';
import { ArrowRight, BadgeCheck, Camera, Heart, Image, Radio, ShieldCheck, Video } from 'lucide-react';
import { nip19 } from 'nostr-tools';
import { Link } from 'react-router-dom';
import { useAuthor } from '@/hooks/useAuthor';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAppContext } from '@/hooks/useAppContext';
import { useNostrPublish } from '@/hooks/useNostrPublish';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { VelvetPostsSection } from '@/components/VelvetPosts';

import { CREATOR_LIST, listIsSelfDeclared } from '@/lib/velvetCreator';
import { useApprovedCreators } from '@/hooks/useApprovedCreators';
import { useCreatorApplication } from '@/hooks/useCreatorApplication';
import { ReportButton } from '@/components/ReportButton';
import { TipButton } from '@/components/VelvetTips';
import { MessageCreatorPanel, MessagePriceEditor } from '@/components/VelvetMessages';
const FAVORITES_LIST = 'velvet-favorite-creators';

function parseFavorites(event: NostrEvent | undefined, owner: string): string[] {
  if (!event || event.kind !== 30000 || event.pubkey !== owner || !event.tags.some(([name, value]) => name === 'd' && value === FAVORITES_LIST)) return [];
  return Array.from(new Set(event.tags.filter(([name, value]) => name === 'p' && /^[0-9a-f]{64}$/i.test(value)).map(([, value]) => value)));
}

interface ProfilePageProps {
  pubkey: string;
}

type CreatorTab = 'posts' | 'photos' | 'videos' | 'live';
const CREATOR_TABS: { id: CreatorTab; label: string; icon: typeof Radio }[] = [
  { id: 'posts', label: 'Posts', icon: Radio },
  { id: 'photos', label: 'Photos', icon: Image },
  { id: 'videos', label: 'Videos', icon: Video },
  { id: 'live', label: 'Live', icon: Camera },
];

/** Read the creator tab from the URL hash (e.g. `#photos`). Unknown values fall back to Posts. */
function tabFromHash(hash: string): CreatorTab {
  const id = hash.replace(/^#/, '');
  return CREATOR_TABS.some((tab) => tab.id === id) ? (id as CreatorTab) : 'posts';
}

function useCreatorRole(pubkey: string) {
  const { nostr } = useNostr();
  return useQuery({
    queryKey: ['velvet-profile-role', pubkey],
    queryFn: async ({ signal }) => {
      // Bound the relay wait so a slow relay cannot leave the profile on its loading skeleton.
      const timeout = AbortSignal.timeout(5000);
      const events = await nostr.query([{ kinds: [30000], authors: [pubkey], '#d': [CREATOR_LIST], limit: 10 }], { signal: AbortSignal.any([signal, timeout]) });
      return events.filter((event) => event.kind === 30000 && event.pubkey === pubkey && event.tags.some(([name, value]) => name === 'd' && value === CREATOR_LIST)).sort((a, b) => b.created_at - a.created_at)[0];
    },
    retry: 1,
    staleTime: 60_000,
  });
}

function FavoriteCard({ pubkey, event }: { pubkey: string; event: NostrEvent | undefined }) {
  let name = `${pubkey.slice(0, 6)}…${pubkey.slice(-4)}`;
  let picture: string | undefined;
  if (event) {
    try {
      const metadata: unknown = JSON.parse(event.content);
      if (typeof metadata === 'object' && metadata !== null) {
        if ('display_name' in metadata && typeof metadata.display_name === 'string') name = metadata.display_name;
        else if ('name' in metadata && typeof metadata.name === 'string') name = metadata.name;
        if ('picture' in metadata && typeof metadata.picture === 'string' && metadata.picture.startsWith('https://')) picture = metadata.picture;
      }
    } catch {
      // Render the abbreviated pubkey when profile metadata is invalid.
    }
  }
  return <Link className="favorite-card" to={`/${nip19.npubEncode(pubkey)}`}><Avatar className="favorite-avatar"><AvatarImage src={picture} alt="" referrerPolicy="no-referrer" /><AvatarFallback>{name.slice(0, 1).toUpperCase()}</AvatarFallback></Avatar><span><strong>{name}</strong><small>Creator profile</small></span><ArrowRight size={15} /></Link>;
}

function ProfileShell({ children }: { children: React.ReactNode }) {
  return (
    <main className="profile-page">
      <div className="profile-content">{children}</div>
      <footer className="profile-footer"><Link to="/">Velvet</Link><span>Independent by nature · Built on Nostr</span><a href="https://shakespeare.diy" target="_blank" rel="noreferrer">Vibed with Shakespeare</a></footer>
    </main>
  );
}

function ProfileLoading() {
  return <ProfileShell><div className="profile-loading"><div className="profile-cover-skeleton" /><div className="profile-loading-row"><div className="profile-avatar-skeleton" /><div><i /><i /></div></div><div className="profile-card-skeleton" /><div className="profile-card-skeleton" /></div></ProfileShell>;
}

export function ProfilePage({ pubkey }: ProfilePageProps) {
  const { nostr } = useNostr();
  const authorQuery = useAuthor(pubkey);
  const { user } = useCurrentUser();
  const { config, updateConfig } = useAppContext();
  const queryClient = useQueryClient();
  const { mutateAsync: publishEvent, isPending: isPublishing } = useNostrPublish();
  const isOwnProfile = user?.pubkey === pubkey;
  const isSiteOwner = user?.pubkey === '0155373ac79b7ffb0f586c3e68396f9e82d46f7afe7016d46ed9ca46ba3e1bed';
  const profileViewMode = isSiteOwner && isOwnProfile ? config.velvetProfileViewMode : 'automatic';
  const viewerPubkey = user?.pubkey;
  const [actionError, setActionError] = useState('');
  const [creatorTab, setCreatorTab] = useState<CreatorTab>(() => tabFromHash(window.location.hash));
  // Relays can be slow or unreachable. After a short wait, stop showing the loading skeleton and
  // render the profile with whatever has loaded, so the page never stays blank.
  const [loadTimedOut, setLoadTimedOut] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setLoadTimedOut(true), 8000);
    return () => window.clearTimeout(timer);
  }, [pubkey]);

  // Keep the tab in sync with the URL hash, so back/forward and shared links work.
  useEffect(() => {
    const onHashChange = () => setCreatorTab(tabFromHash(window.location.hash));
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const selectCreatorTab = (tab: CreatorTab) => {
    setCreatorTab(tab);
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${tab}`);
  };

  const handleTabKey = (event: React.KeyboardEvent<HTMLButtonElement>, current: CreatorTab) => {
    const index = CREATOR_TABS.findIndex((tab) => tab.id === current);
    let next: number | undefined;
    if (event.key === 'ArrowRight') next = (index + 1) % CREATOR_TABS.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + CREATOR_TABS.length) % CREATOR_TABS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = CREATOR_TABS.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    const tab = CREATOR_TABS[next].id;
    selectCreatorTab(tab);
    document.getElementById(`tab-${tab}`)?.focus();
  };

  const roleQuery = useCreatorRole(pubkey);
  const approvedQuery = useApprovedCreators();
  const application = useCreatorApplication();
  // A creator layout needs a self-declared creator list AND moderator approval.
  // Automatic mode uses both. The creator preview mode is for the site owner's testing only.
  const isSelfDeclared = listIsSelfDeclared(roleQuery.data, CREATOR_LIST, pubkey);
  const isApproved = approvedQuery.data?.has(pubkey) ?? false;
  // Approval by a moderator (held by the Velvet API) is the gate. The relay list is not required,
  // so an approved creator still shows when relays are slow or missing their list.
  const isCreator = profileViewMode === 'automatic'
    ? isApproved
    : profileViewMode === 'creator';

  const viewerFavoritesQuery = useQuery({
    queryKey: ['velvet-favorite-creators', 'viewer', viewerPubkey ?? ''],
    queryFn: async ({ signal }) => {
      if (!viewerPubkey) return undefined;
      const events = await nostr.query([{ kinds: [30000], authors: [viewerPubkey], '#d': [FAVORITES_LIST], limit: 10 }], { signal });
      return events.filter((event) => event.kind === 30000 && event.pubkey === viewerPubkey && event.tags.some(([name, value]) => name === 'd' && value === FAVORITES_LIST)).sort((a, b) => b.created_at - a.created_at)[0];
    },
    enabled: Boolean(viewerPubkey),
    staleTime: 0,
  });
  const viewerFavoritePubkeys = useMemo(() => parseFavorites(viewerFavoritesQuery.data, viewerPubkey ?? ''), [viewerFavoritesQuery.data, viewerPubkey]);
  const profileFavoritesQuery = useQuery({
    queryKey: ['velvet-favorite-creators', 'profile', pubkey],
    queryFn: async ({ signal }) => {
      const events = await nostr.query([{ kinds: [30000], authors: [pubkey], '#d': [FAVORITES_LIST], limit: 10 }], { signal });
      return events.filter((event) => event.kind === 30000 && event.pubkey === pubkey && event.tags.some(([name, value]) => name === 'd' && value === FAVORITES_LIST)).sort((a, b) => b.created_at - a.created_at)[0];
    },
    enabled: !isCreator,
    staleTime: 60_000,
  });
  const profileFavoritePubkeys = useMemo(() => parseFavorites(profileFavoritesQuery.data, pubkey), [profileFavoritesQuery.data, pubkey]);
  const isFavorited = viewerFavoritePubkeys.includes(pubkey);

  const favoritesProfilesQuery = useQuery({
    queryKey: ['velvet-favorite-profile-metadata', pubkey, profileFavoritePubkeys],
    queryFn: async ({ signal }) => {
      if (profileFavoritePubkeys.length === 0) return [];
      const events = await nostr.query([{ kinds: [0], authors: profileFavoritePubkeys.slice(0, 100), limit: 100 }], { signal });
      const newest = new Map<string, NostrEvent>();
      for (const event of events) {
        const previous = newest.get(event.pubkey);
        if (!previous || event.created_at > previous.created_at) newest.set(event.pubkey, event);
      }
      return Array.from(newest.values());
    },
    enabled: !isCreator && profileFavoritePubkeys.length > 0,
    staleTime: 60_000,
  });
  const favoriteProfiles = new Map((favoritesProfilesQuery.data ?? []).map((event) => [event.pubkey, event]));
  const visibleFavoritePubkeys = profileFavoritePubkeys.slice(0, 100);

  const metadata = authorQuery.data?.metadata;
  const displayName = metadata?.display_name || metadata?.name || `${pubkey.slice(0, 8)}…${pubkey.slice(-6)}`;
  useSeoMeta({ title: `${displayName} — Velvet`, description: metadata?.about || `Nostr profile for ${displayName} on Velvet.` });

  const writeFavorites = async (target: string) => {
    if (!user || !viewerPubkey) return;
    setActionError('');
    const sourceFavorites = viewerFavoritePubkeys;
    const current = new Set(sourceFavorites);
    if (current.has(target)) current.delete(target);
    else current.add(target);
    const tags: string[][] = [
      ['d', FAVORITES_LIST],
      ['title', 'Velvet favorite creators'],
      ['description', 'Creator profiles this account chose to favorite on Velvet. This list is public.'],
      ['client', 'Velvet'],
      ...Array.from(current, (favorite) => ['p', favorite]),
      ['alt', 'Public list of creator profiles favorited by this Nostr account.'],
    ];
    const published = await publishEvent({ kind: 30000, content: '', tags });
    queryClient.setQueryData(['velvet-favorite-creators', 'viewer', viewerPubkey], published);
    if (isOwnProfile) queryClient.setQueryData(['velvet-favorite-creators', 'profile', pubkey], published);
    await queryClient.invalidateQueries({ queryKey: ['velvet-favorite-profile-metadata'] });
  };


  const toggleFavorite = async () => {
    if (!user || !isCreator || user.pubkey === pubkey || isPublishing) return;
    try {
      await writeFavorites(pubkey);
    } catch {
      setActionError('Favorite update did not publish. Check your relay connection and try again.');
    }
  };

  if (!loadTimedOut && (authorQuery.isPending || (profileViewMode === 'automatic' && roleQuery.isPending))) return <ProfileLoading />;

  const setCreatorStatus = async (shouldOptIn: boolean) => {
    if (!user || !isOwnProfile || isPublishing) return;
    setActionError('');
    // File the moderation application first. It goes to the Velvet API, not to relays,
    // so a relay problem must not stop a creator from reaching a moderator.
    if (shouldOptIn) {
      try {
        await application.apply.mutateAsync();
      } catch {
        setActionError('Your application could not be sent to Velvet moderators. Check your connection and try again.');
        return;
      }
    } else {
      // Withdraw approval on the Velvet API first. Without this, the creator layout stays on.
      try {
        await application.withdraw.mutateAsync();
      } catch {
        setActionError('Your opt-out could not be saved. Check your connection and try again.');
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ['velvet-approved-creators'] });
    }
    try {
      const tags: string[][] = [
        ['d', CREATOR_LIST],
        ['title', 'Velvet adult creator profile'],
        ['description', 'Self-identification as an adult creator on Velvet. Public, optional, and not independently verified.'],
        ...(shouldOptIn ? [['p', user.pubkey]] : []),
        ['alt', shouldOptIn ? 'Public self-identification as an adult creator for Velvet; not independently verified.' : 'Opted out of public Velvet creator self-identification.'],
      ];
      const published = await publishEvent({ kind: 30000, content: '', tags });
      queryClient.setQueryData(['velvet-profile-role', pubkey], published);
      await queryClient.invalidateQueries({ queryKey: ['velvet-profile-posts', pubkey] });
      await queryClient.invalidateQueries({ queryKey: ['velvet-public-creators'] });
    } catch {
      setActionError('Your application was sent, but your profile list did not publish to relays. Check your relay connection and try again.');
    }
  };

  return (
    <ProfileShell>
      <section className={`profile-hero ${isCreator ? 'profile-hero-creator' : ''}`}>
        {metadata?.banner?.startsWith('https://') ? <img className="profile-cover" src={metadata.banner} alt="" referrerPolicy="no-referrer" /> : <div className="profile-cover profile-cover-fallback"><span>v.</span></div>}
        <div className="profile-identity-row">
          <Avatar className="profile-avatar"><AvatarImage src={metadata?.picture?.startsWith('https://') ? metadata.picture : undefined} alt="" referrerPolicy="no-referrer" /><AvatarFallback>{displayName.slice(0, 1).toUpperCase()}</AvatarFallback></Avatar>
          <div className="profile-actions">
            {isCreator && <span className="creator-label"><BadgeCheck size={14} /> Adult creator · self-identified</span>}
            {!isOwnProfile && user && <ReportButton targetType="profile" targetRef={pubkey} className="secondary-button" />}
            {isOwnProfile ? <Link className="secondary-button" to="/">Back to Velvet</Link> : isCreator && user && <button className={isFavorited ? 'secondary-button favorite-button favorited' : 'secondary-button favorite-button'} disabled={isPublishing || viewerFavoritesQuery.isPending} onClick={() => void toggleFavorite()}><Heart size={15} fill={isFavorited ? 'currentColor' : 'none'} /> {isFavorited ? 'Favorited' : 'Favorite creator'}</button>}
          </div>
        </div>
        <div className="profile-heading"><div><h1>{displayName}</h1><span className="profile-npub">{nip19.npubEncode(pubkey).slice(0, 18)}…{nip19.npubEncode(pubkey).slice(-6)}</span></div>{metadata?.nip05 && <span className="profile-nip05"><BadgeCheck size={14} /> {metadata.nip05}</span>}</div>
        {metadata?.about && <p className="profile-about">{metadata.about}</p>}
        <div className="profile-links">{metadata?.website?.startsWith('https://') && <a href={metadata.website} target="_blank" rel="noreferrer">{metadata.website.replace(/^https:\/\//, '')} <ArrowRight size={13} /></a>}<span><ShieldCheck size={13} /> Nostr identity</span></div>
        {user && isOwnProfile && isSiteOwner && <div className="creator-optin-callout profile-view-testing"><div><span className="eyebrow">SITE OWNER TESTING</span><strong>Profile preview mode</strong><p>Switch the layout locally without publishing a role change. This only changes how your profile appears on this device.</p></div><div className="profile-view-toggle" role="group" aria-label="Profile preview mode"><button className={profileViewMode === 'automatic' ? 'secondary-button selected' : 'secondary-button'} aria-pressed={profileViewMode === 'automatic'} onClick={() => updateConfig((current) => ({ ...current, velvetProfileViewMode: 'automatic' }))}>Automatic</button><button className={profileViewMode === 'regular' ? 'secondary-button selected' : 'secondary-button'} aria-pressed={profileViewMode === 'regular'} onClick={() => updateConfig((current) => ({ ...current, velvetProfileViewMode: 'regular' }))}>Regular view</button><button className={profileViewMode === 'creator' ? 'secondary-button selected' : 'secondary-button'} aria-pressed={profileViewMode === 'creator'} onClick={() => updateConfig((current) => ({ ...current, velvetProfileViewMode: 'creator' }))}>Creator view</button></div></div>}
        {user && isOwnProfile && profileViewMode === 'automatic' && !isApproved && application.status !== 'pending' && !isSelfDeclared && <div className="creator-optin-callout"><div><span className="eyebrow">CREATOR PROFILE</span><strong>Work in the adult industry?</strong><p>Opt in to a creator profile to apply for Velvet discovery. A moderator reviews each application. This is a public, self-identified label—not verification.</p></div><button className="primary-button" disabled={isPublishing || application.apply.isPending} onClick={() => void setCreatorStatus(true)}>{isPublishing || application.apply.isPending ? 'Updating…' : 'Opt in as creator'} <ArrowRight size={15} /></button></div>}
        {user && isOwnProfile && profileViewMode === 'automatic' && isSelfDeclared && !isApproved && <div className="creator-optin-callout"><div><span className="eyebrow">CREATOR APPLICATION</span><strong>{application.status === 'rejected' ? 'Your application was not approved.' : 'Your application is pending review.'}</strong><p>{application.status === 'rejected' ? 'You can apply again. A moderator will review it.' : 'A moderator reviews each creator application. Your creator layout appears once it is approved.'}</p></div>{application.status !== 'pending' && <button className="primary-button" disabled={application.apply.isPending} onClick={() => void application.apply.mutateAsync()}>{application.apply.isPending ? 'Sending…' : 'Apply again'}</button>}</div>}
        {user && isOwnProfile && profileViewMode === 'automatic' && isCreator && <div className="creator-optin-callout creator-opted-in"><div><span className="eyebrow">CREATOR PROFILE · PUBLIC</span><strong>Your profile is set to creator mode.</strong><p>Your creator label is self-identified and public on Nostr. You can switch back to a regular profile here.</p></div><button className="secondary-button" disabled={isPublishing || application.withdraw.isPending} onClick={() => void setCreatorStatus(false)}>{isPublishing || application.withdraw.isPending ? 'Updating…' : 'Opt out'}</button></div>}
        {actionError && <p className="error-message profile-action-error" role="alert">{actionError}</p>}
      </section>

      {isCreator ? <>
        <section className="profile-section" aria-label="Support this creator">
          <div className="profile-actions">
            {!isOwnProfile && user && <TipButton pubkey={pubkey} className="secondary-button" />}
          </div>
          {!isOwnProfile && <MessageCreatorPanel pubkey={pubkey} />}
          {isOwnProfile && <MessagePriceEditor pubkey={pubkey} />}
          {isOwnProfile && <Link className="secondary-button" to="/messages">Open messages</Link>}
        </section>
        <div className="creator-profile-tabs" role="tablist" aria-label="Creator profile sections">
          {CREATOR_TABS.map(({ id, label, icon: Icon }) => (
            <button key={id} id={`tab-${id}`} type="button" role="tab" aria-selected={creatorTab === id} aria-controls={`panel-${id}`} tabIndex={creatorTab === id ? 0 : -1} className={creatorTab === id ? 'creator-tab-active' : undefined} onClick={() => selectCreatorTab(id)} onKeyDown={(event) => handleTabKey(event, id)}>
              <Icon size={15} /> {label}
            </button>
          ))}
        </div>
        <div role="tabpanel" id={`panel-${creatorTab}`} aria-labelledby={`tab-${creatorTab}`}>
        {creatorTab === 'posts' && <VelvetPostsSection pubkey={pubkey} displayName={displayName} canPost={isCreator} section="posts" />}
        {creatorTab === 'photos' && <VelvetPostsSection pubkey={pubkey} displayName={displayName} canPost={isCreator} section="photos" />}
        {creatorTab === 'videos' && <VelvetPostsSection pubkey={pubkey} displayName={displayName} canPost={isCreator} section="videos" />}
        {creatorTab === 'live' && <section className="profile-section" id="live"><div className="profile-section-heading"><div><span className="eyebrow">LIVE SHOWS</span><h2>Live</h2></div></div><div className="profile-empty"><Camera size={20} /><strong>Live show foundation</strong><span>Live activity announcements can use NIP-53. Streaming provider setup is a separate step.</span></div></section>}
        </div>
      </> : <section className="profile-section favorites-section"><div className="profile-section-heading"><div><span className="eyebrow">YOUR CREATOR LIST</span><h2>{isOwnProfile ? 'Favorite creators' : `${displayName}’s favorites`}</h2></div>{isOwnProfile && <span className="favorites-privacy"><ShieldCheck size={13} /> Public Nostr list</span>}</div>
        {profileFavoritesQuery.isPending || (profileFavoritePubkeys.length > 0 && favoritesProfilesQuery.isPending) ? <div className="profile-card-skeleton" /> : visibleFavoritePubkeys.length > 0 ? <><div className="favorite-grid">{visibleFavoritePubkeys.map((favoritePubkey) => <FavoriteCard key={favoritePubkey} pubkey={favoritePubkey} event={favoriteProfiles.get(favoritePubkey)} />)}</div>{profileFavoritePubkeys.length > visibleFavoritePubkeys.length && <p className="favorites-overflow">Showing first {visibleFavoritePubkeys.length} of {profileFavoritePubkeys.length} favorites.</p>}</> : <div className="profile-empty"><Heart size={20} /><strong>{isOwnProfile ? 'No favorite creators yet' : 'No public creator favorites'}</strong><span>{isOwnProfile ? 'Visit a creator profile and tap Favorite creator to add them here.' : 'This user has not shared any favorite creators.'}</span></div>}
      </section>}
      <div className="profile-disclaimer"><ShieldCheck size={15} /> Creator status is self-identified, not independently verified. Profile details, posts, and public favorites are visible on Nostr. Nostr clients cannot enforce audience visibility beyond Velvet’s own interface.</div>
    </ProfileShell>
  );
}
