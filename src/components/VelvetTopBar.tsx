import { useEffect, useState, type FormEvent } from 'react';
import { Bell, Mail, Menu, Search, X } from 'lucide-react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { LoginArea } from '@/components/auth/LoginArea';
import { useUnreadMessages } from '@/hooks/useUnreadMessages';

interface VelvetTopBarProps {
  menuOpen: boolean;
  /** Only provided on pages with a left sidebar (the home page). */
  onMenuToggle?: () => void;
}

/** The Velvet top bar. Rendered once by VelvetLayout so it appears on every page. */
export function VelvetTopBar({ menuOpen, onMenuToggle }: VelvetTopBarProps) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlQuery = searchParams.get('q') ?? '';
  const [query, setQuery] = useState(urlQuery);
  const onHome = pathname === '/';
  const unread = useUnreadMessages();

  // Keep the input in sync when the URL changes (for example, when navigating back).
  useEffect(() => {
    setQuery(urlQuery);
  }, [urlQuery]);

  const handleChange = (value: string) => {
    setQuery(value);
    // On the home page, the feed filters live as you type. Elsewhere, search runs on Enter.
    if (onHome) {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set('q', value);
        else next.delete('q');
        return next;
      }, { replace: true });
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (onHome) return;
    const params = query ? `?q=${encodeURIComponent(query)}` : '';
    navigate(`/${params}`);
  };

  return (
    <header className="topbar">
      {onMenuToggle && (
        <button
          type="button"
          className="icon-button mobile-menu"
          aria-label={menuOpen ? 'Close menu' : 'Open menu'}
          aria-expanded={menuOpen}
          onClick={onMenuToggle}
        >
          {menuOpen ? <X size={20} /> : <Menu size={20} />}
        </button>
      )}
      <Link to="/" className="brand-lockup"><span className="brand-mark">v.</span><span>velvet<span className="brand-dot">.</span></span></Link>
      <form className="top-search" role="search" onSubmit={handleSubmit}>
        <Search size={17} aria-hidden="true" />
        <input
          type="search"
          aria-label="Search Velvet"
          placeholder="Search creator posts…"
          value={query}
          onChange={(event) => handleChange(event.target.value)}
        />
        <kbd aria-hidden="true">⌘ K</kbd>
      </form>
      <div className="top-actions">
        <Link to="/messages" className="icon-button relative" aria-label={unread > 0 ? `Messages, ${unread} new` : 'Messages'}>
          <Mail size={19} />
          {unread > 0 && (
            <span className="absolute -right-0.5 -top-0.5 flex min-w-4 h-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground ring-2 ring-background" aria-hidden="true">
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </Link>
        <button type="button" className="icon-button" aria-label="Notifications"><Bell size={19} /><i /></button>
        <LoginArea className="login-area" />
      </div>
    </header>
  );
}

export default VelvetTopBar;
