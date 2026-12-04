import { useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { VelvetTopBar } from '@/components/VelvetTopBar';
import { useAgeConfirmed } from '@/lib/velvetAgeGate';

export interface VelvetLayoutContext {
  mobileNav: boolean;
  setMobileNav: (open: boolean) => void;
}

/** Shared frame for every page: the top bar sits above whichever route is active. */
export function VelvetLayout() {
  const [mobileNav, setMobileNav] = useState(false);
  const { pathname } = useLocation();
  const ageConfirmed = useAgeConfirmed();
  // The home page shows a full-screen 18+ gate first. Keep the bar hidden until it is passed.
  const onGate = pathname === '/' && !ageConfirmed;
  // Only the home page has a left sidebar, so only it gets the mobile menu button.
  const hasSidebar = pathname === '/';
  const context: VelvetLayoutContext = { mobileNav, setMobileNav };

  return (
    <div className="velvet-app">
      {!onGate && (
        <VelvetTopBar
          menuOpen={mobileNav}
          onMenuToggle={hasSidebar ? () => setMobileNav(!mobileNav) : undefined}
        />
      )}
      <Outlet context={context} />
    </div>
  );
}

export default VelvetLayout;
