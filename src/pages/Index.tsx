import { useEffect, useState } from 'react';
import { useSeoMeta } from '@unhead/react';
import { useQuery } from '@tanstack/react-query';
import { useNostr } from '@nostrify/react';
import {
  ArrowDownRight, ArrowRight, Bell, Compass, LockKeyhole, Menu, Radio,
  Search, ShieldCheck, Sun, Moon, Users, Wallet, X,
} from 'lucide-react';
import { LoginArea } from '@/components/auth/LoginArea';
import { useVelvetFeed, VelvetPostCard } from '@/components/VelvetPosts';
import { WalletModal } from '@/components/WalletModal';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useTheme } from '@/hooks/useTheme';
import type { VelvetPost } from '@/lib/velvetPosts';
import { nip19 } from 'nostr-tools';
import { Link } from 'react-router-dom';

function VelvetThemeToggle({ theme, setTheme }: { theme: string; setTheme: (theme: 'light' | 'dark') => void }) {
  const dark = theme === 'dark';
  return <button className="icon-button theme-toggle" aria-label={`Switch to ${dark ? 'light' : 'dark'} mode`} title={`Switch to ${dark ? 'light' : 'dark'} mode`} onClick={() => setTheme(dark ? 'light' : 'dark')}>{dark ? <Sun size={18} /> : <Moon size={18} />}</button>;
}

function AgeGate({ onEnter }: { onEnter: () => void }) {
  const [confirmed, setConfirmed] = useState(false);
  return (
    <main className="age-screen">
      <div className="age-grain" aria-hidden="true" />
      <div className="age-card">
        <a href="/" className="brand-lockup age-brand"><span className="brand-mark">v.</span><span>velvet<span className="brand-dot">.</span></span></a>
        <div className="age-rule" />
        <p className="eyebrow">A creator-first network</p>
        <h1>Made for the people<br />behind the work.</h1>
        <p className="age-copy">A more human corner of the internet for adult creators, performers, and the people who support them.</p>
        <div className="age-notice"><ShieldCheck size={19} /><span>Velvet is an 18+ community. This experience is intended for adults only.</span></div>
        <label className="age-check"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /><span>I confirm that I am at least 18 years old and can legally access this site where I live.</span></label>
        <button className="primary-button age-enter" disabled={!confirmed} onClick={onEnter}>Enter Velvet <ArrowRight size={17} /></button>
        <p className="age-footnote">By continuing, you agree to follow our community standards. <a href="https://shakespeare.diy" target="_blank" rel="noreferrer">Learn more</a></p>
        <div className="age-footer"><span>Independent by nature.</span><span>Powered by Nostr <span className="purple-dot">●</span></span></div>
      </div>
    </main>
  );
}

const Index = () => {
  useSeoMeta({ title: 'Velvet — a creator-first Nostr community', description: 'A more human corner of the internet for adult creators, performers, and the people who support them. Independent by nature, powered by Nostr.' });
  const [entered, setEntered] = useState(() => {
    try { return sessionStorage.getItem('velvet-age-confirmed') === 'yes'; } catch { return false; }
  });
  const [search, setSearch] = useState('');
  const [mobileNav, setMobileNav] = useState(false);
  const { nostr } = useNostr();
  const { user, metadata } = useCurrentUser();
  const { theme, setTheme } = useTheme();
  const currentProfileName = metadata?.display_name || metadata?.name || '';
  const feed = useVelvetFeed();
  // Creator status check: a user can post only when their own Velvet creator list is opted in.
  const ownCreatorQuery = useQuery({
    queryKey: ['velvet-profile-role', user?.pubkey ?? ''],
    queryFn: async ({ signal }) => {
      if (!user) return undefined;
      const events = await nostr.query([{ kinds: [30000], authors: [user.pubkey], '#d': ['velvet-adult-creators'], limit: 10 }], { signal });
      return events.filter((event) => event.kind === 30000 && event.pubkey === user.pubkey && event.tags.some(([name, value]) => name === 'd' && value === 'velvet-adult-creators')).sort((a, b) => b.created_at - a.created_at)[0];
    },
    enabled: entered && Boolean(user),
    staleTime: 60_000,
  });
  const isCreatorUser = Boolean(user && ownCreatorQuery.data?.kind === 30000 && ownCreatorQuery.data.pubkey === user.pubkey && ownCreatorQuery.data.tags.some(([name, value]) => name === 'd' && value === 'velvet-adult-creators') && ownCreatorQuery.data.tags.some(([name, value]) => name === 'p' && value === user.pubkey));
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    document.documentElement.classList.toggle('light', theme !== 'dark');
    document.documentElement.style.colorScheme = theme === 'dark' ? 'dark' : 'light';
  }, [theme]);

  // useVelvetFeed already keeps only validated kind 35421 Velvet posts. Search filters on title and text.
  const posts: VelvetPost[] = (feed.data ?? [])
    .filter((post) => !search || `${post.title} ${post.body ?? ''}`.toLowerCase().includes(search.toLowerCase()))
    .slice(0, 30);

  const enter = () => {
    try { sessionStorage.setItem('velvet-age-confirmed', 'yes'); } catch { /* Session storage may be unavailable. */ }
    setEntered(true);
  };

  if (!entered) return <AgeGate onEnter={enter} />;

  return (
    <div className="velvet-app">
      <header className="topbar">
        <button className="icon-button mobile-menu" aria-label="Open menu" onClick={() => setMobileNav(!mobileNav)}>{mobileNav ? <X size={20} /> : <Menu size={20} />}</button>
        <a href="/" className="brand-lockup"><span className="brand-mark">v.</span><span>velvet<span className="brand-dot">.</span></span></a>
        <div className="top-search"><Search size={17} /><input aria-label="Search Velvet" placeholder="Search creator posts…" value={search} onChange={(event) => setSearch(event.target.value)} /><kbd>⌘ K</kbd></div>
        <div className="top-actions"><VelvetThemeToggle theme={theme} setTheme={setTheme} />{user && <WalletModal />}<button className="icon-button" aria-label="Notifications"><Bell size={19} /><i /></button>{user && <Link className="profile-chip" to={`/${nip19.npubEncode(user.pubkey)}`}><span>{currentProfileName || 'My profile'}</span><ArrowRight size={14} /></Link>}<LoginArea className="login-area" /></div>
      </header>

      <div className="app-layout">
        <aside className={`left-sidebar ${mobileNav ? 'sidebar-open' : ''}`}>
          <nav className="main-nav" aria-label="Main navigation">
            <a href="#feed" className="nav-link nav-active" onClick={() => setMobileNav(false)}><Compass size={18} /> Home <span className="nav-indicator" /></a>
            <Link className="nav-link" to="/creators" onClick={() => setMobileNav(false)}><Users size={18} /> Creators <ArrowRight className="nav-trailing" size={14} /></Link>
          </nav>
          <div className="sidebar-divider" />
          <div className="sidebar-label">YOUR SPACE</div>
          <Link className="nav-link" to={user ? `/${nip19.npubEncode(user.pubkey)}` : '/creators'} onClick={() => setMobileNav(false)}><Wallet size={18} /> {user ? 'My profile' : 'Creator directory'} <ArrowRight className="nav-trailing" size={14} /></Link>
          <a href="#safety" className="nav-link" onClick={() => setMobileNav(false)}><ShieldCheck size={18} /> Safety & privacy</a>
          <div className="sidebar-promo" id="creator-tools"><div className="promo-icon"><LockKeyhole size={17} /></div><h3>Your work. Your keys.</h3><p>Public by default—share thoughtfully and keep control of your identity.</p><Link className="promo-action" to={user ? `/${nip19.npubEncode(user.pubkey)}` : '/creators'}>OPEN CREATOR PROFILE <ArrowRight size={13} /></Link></div>
          <div className="sidebar-bottom">{!user && <span className="sidebar-signin-hint">Sign in to create a profile</span>}<a href="#safety"><ShieldCheck size={16} /> Community guidelines</a><a href="https://shakespeare.diy" target="_blank" rel="noreferrer">Vibed with Shakespeare</a><span>© 2026 Velvet · Built on Nostr</span></div>
        </aside>

        <main className="main-column" id="feed">
          <section className="welcome-banner" id="discover">
            <div className="banner-copy"><div className="banner-kicker"><span className="live-dot" /> A NEW KIND OF CREATOR SPACE</div><h1>Your work.<br /><em>Your people.</em></h1><p>Posts from opt-in adult creators on Velvet. Every post is marked 18+, and media stays blurred until you choose to see it.</p><Link className="banner-link" to="/creators">Meet opt-in creators <ArrowRight size={16} /></Link></div>
            <div className="banner-art" aria-hidden="true"><div className="art-orbit orbit-one" /><div className="art-orbit orbit-two" /><div className="art-glow" /><div className="art-letter">v</div><div className="art-caption">INDEPENDENT<br />BY NATURE</div><div className="art-stamp">18+ <span>✳</span></div></div>
            <div className="banner-bottom"><span><LockKeyhole size={13} /> YOU CONTROL YOUR IDENTITY</span><span>OPEN PROTOCOL <span className="purple-dot">●</span></span></div>
          </section>

          <div className="feed-heading"><div><span className="eyebrow">THE CONVERSATION</span><h2>Latest Velvet posts</h2></div><span className="sort-button">Latest</span></div>
          {feed.isPending ? <div className="feed-loading"><div className="skeleton-avatar" /><div className="skeleton-lines"><i /><i /><i /></div></div> : feed.isError ? <div className="empty-feed"><div className="empty-icon"><Radio size={21} /></div><h3>Couldn’t load posts</h3><p>Check your relay connection and try again.</p><button className="text-button" onClick={() => void feed.refetch()}>Retry <ArrowRight size={15} /></button></div> : posts.length > 0 ? <div className="post-list">{posts.map((post) => <VelvetPostCard key={post.event.id} post={post} showAuthor />)}</div> : <div className="empty-feed"><div className="empty-icon"><Radio size={21} /></div><span className="eyebrow">YOUR NETWORK, YOUR FEED</span><h3>It’s quiet in here. For now.</h3><p>Velvet posts from creators will appear here.</p>{isCreatorUser ? <Link className="text-button" to={user ? `/${nip19.npubEncode(user.pubkey)}` : '/creators'}>Write your first post <ArrowRight size={15} /></Link> : <Link className="text-button" to="/creators">Meet Velvet creators <ArrowRight size={15} /></Link>}</div>}
          <div className="feed-end"><span /> YOU’RE ALL CAUGHT UP <span /></div>
        </main>

        <aside className="right-sidebar">
          <section className="side-card community-card" id="community"><div className="side-card-title"><div><span className="eyebrow">A BETTER KIND OF SOCIAL</span><h3>Built for creators.</h3></div><ArrowDownRight size={19} /></div><p>Velvet brings independent adult creators together on an open, people-powered network.</p><Link className="side-link" to="/creators">Meet opt-in creators <ArrowRight size={14} /></Link></section>
          <section className="side-card guide-card" id="safety"><div className="guide-heading"><div className="guide-symbol"><ShieldCheck size={17} /></div><span className="eyebrow">YOUR SAFETY MATTERS</span></div><h3>Good boundaries.<br />Better community.</h3><p>Every Velvet post is marked 18+. Media is blurred until you choose to view it. Creators decide what they share.</p><a href="#community" className="side-link">Read our guidelines <ArrowRight size={14} /></a></section>
          <footer className="right-footer"><a href="#community">About</a><a href="#safety">Privacy</a><a href="#safety">Guidelines</a><span>Independent by nature. <span className="purple-dot">●</span></span></footer>
        </aside>
      </div>
    </div>
  );
};

export default Index;
