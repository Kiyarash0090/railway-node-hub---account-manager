import React, { Suspense, useCallback, useEffect, useState, useRef } from 'react';
import { HubProvider, useHubUI, useBackHandler, HubTab } from './context/HubContext';
import { AuthGate } from './components/AuthGate';
import { Sidebar, Topbar, navSection } from './components/Shell';
import { MobileTabBar } from './components/MobileTabBar';
import { GlobalSearch } from './components/GlobalSearch';
import { AddAccountModal } from './components/AddAccountModal';
import { UpdatePrompt } from './components/UpdatePrompt';
import {
  HomeViewLazy,
  AccountsManagerLazy,
  NodesViewLazy,
  SettingsViewLazy,
  DeployModalLazy,
  preloadAllViewsIdle,
} from './lazyViews';
import { useMobileSwipe, MOBILE_NAV_TABS } from './hooks/useMobileSwipe';
import { apiFetch } from './services/authApi';
import { CornerDownLeft, Loader2 } from 'lucide-react';

/** Shown only while a tab chunk is still in flight (first visit before the
 *  idle prefetch lands); sized like a content panel to avoid layout jump. */
const TabFallback: React.FC = () => (
  <div className="glass-lite flex items-center justify-center gap-2 rounded-[24px] p-10 text-xs text-slate-300">
    <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
    <span>در حال بارگذاری…</span>
  </div>
);

/** Modal-shaped placeholder while the deploy chunk loads first time. */
const ModalFallback: React.FC = () => (
  <div className="fixed inset-0 z-[2000] flex items-end sm:items-center justify-center bg-black/45 p-0 sm:p-3 modal-backdrop-anim">
    <div className="rounded-t-[28px] sm:rounded-[28px] glass-modal px-6 py-5 flex items-center gap-2 text-xs text-slate-200 modal-content-anim w-full sm:w-auto justify-center">
      <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
      <span>در حال بارگذاری…</span>
    </div>
  </div>
);

const AppContent: React.FC = () => {
  const { activeTab, setActiveTab, showExitToast } = useHubUI();

  const [isDeployOpen, setIsDeployOpen] = useState(false);
  const [deployEverOpened, setDeployEverOpened] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isAddAccountOpen, setIsAddAccountOpen] = useState(false);
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    preloadAllViewsIdle();
  }, []);

  // Presence heartbeat: while the app is open and visible, tell the server
  // every 30s so bot polling + budget monitor keep running. When the app
  // closes (or stays hidden), heartbeats stop and the server suspends all
  // background activity after a short grace period, letting Railway
  // Serverless sleep the service. Authenticated API traffic also counts
  // as presence server-side; this covers idle reading with no sync.
  useEffect(() => {
    const beat = () => {
      if (document.visibilityState !== 'visible') return;
      apiFetch('/api/presence', { method: 'POST' }).catch(() => {});
    };
    beat();
    const timer = window.setInterval(beat, 30_000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') beat();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // ⌘K / Ctrl+K opens the global search palette.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsSearchOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const openDeploy = useCallback(() => {
    setDeployEverOpened(true);
    setIsDeployOpen(true);
  }, []);

  // Mobile back button: closes DeployModal if open
  useBackHandler(isDeployOpen, () => setIsDeployOpen(false));

  // Directional page transition between the three main sections.
  const lastAnimRef = useRef<{ tab: HubTab; animClass: string }>({
    tab: activeTab,
    animClass: 'page-transition',
  });
  if (lastAnimRef.current.tab !== activeTab) {
    const prevIndex = MOBILE_NAV_TABS.indexOf(navSection(lastAnimRef.current.tab));
    const nextIndex = MOBILE_NAV_TABS.indexOf(navSection(activeTab));
    const animClass =
      prevIndex !== -1 && nextIndex !== -1 && prevIndex !== nextIndex
        ? nextIndex > prevIndex
          ? 'page-transition-from-left'
          : 'page-transition-from-right'
        : 'page-transition';
    lastAnimRef.current = { tab: activeTab, animClass };
  }
  const pageTransitionClass = lastAnimRef.current.animClass;

  // Touch gesture support: swipe left/right between sections on mobile
  const { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel } = useMobileSwipe({
    tabs: MOBILE_NAV_TABS,
    activeTab: navSection(activeTab),
    onTabChange: setActiveTab,
    containerRef: mainRef,
    disabled: isDeployOpen || isSearchOpen || isAddAccountOpen,
  });

  // Add-account is a popup now, opened in place from the header, home or
  // the accounts tab — no tab switch, no inline collapsible form.
  const handleOpenAddAccount = useCallback(() => {
    setIsAddAccountOpen(true);
  }, []);

  return (
    <div
      className="relative min-h-screen w-full max-w-full overflow-x-clip glass-canvas text-slate-100 antialiased selection:bg-sky-400/25 selection:text-white touch-pan-y"
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchCancel}
    >
      {/* Animated aurora glows behind the glass (one blurred layer) */}
      <div className="aurora-bg" aria-hidden="true" />

      {/* No z-index here: a stacking context on this wrapper traps fixed
          sheets/modals (z-1200+) under the mobile capsule nav (z-50). */}
      <div className="relative flex min-h-screen">
        <Sidebar />

        <div className="flex min-w-0 flex-1 flex-col">
          <Topbar
            onOpenAddAccount={handleOpenAddAccount}
            onOpenSearch={() => setIsSearchOpen(true)}
          />

          <main
            ref={mainRef}
            className="mx-auto w-full max-w-6xl flex-1 px-3 py-5 sm:px-5 sm:py-6 overflow-x-clip"
          >
            <div key={activeTab} className={pageTransitionClass}>
              <Suspense fallback={<TabFallback />}>
                {activeTab === 'home' && <HomeViewLazy onOpenAddAccount={handleOpenAddAccount} />}
                {activeTab === 'accounts' && (
                  <AccountsManagerLazy onOpenAddAccount={handleOpenAddAccount} />
                )}
                {activeTab === 'account' && <NodesViewLazy onOpenDeploy={openDeploy} />}
                {activeTab === 'settings' && <SettingsViewLazy />}
              </Suspense>
            </div>
          </main>

          <footer className="mx-auto w-full max-w-6xl px-3 sm:px-5 pb-[max(6.5rem,calc(env(safe-area-inset-bottom)+5.5rem))] lg:pb-8 pt-2">
            <div className="flex items-center justify-center gap-2.5 border-t border-white/[0.08] pt-4 text-center">
              <span dir="ltr" className="text-xs font-bold tracking-tight text-slate-200">
                Railway Hub
              </span>
              <span className="text-slate-600" aria-hidden="true">·</span>
              <span className="text-[11px] text-slate-400">مدیریت متمرکز اکانت‌ها و سرویس‌ها</span>
            </div>
          </footer>
        </div>
      </div>

      {/* Exit confirmation toast for Android/Mobile PWA at root history */}
      {showExitToast && (
        <div className="fixed bottom-[max(5.5rem,calc(env(safe-area-inset-bottom)+4.75rem))] inset-x-0 mx-auto w-fit z-[9999] pointer-events-none toast-anim px-4">
          <div className="flex items-center gap-2 rounded-full glass-modal px-4 py-2.5 text-xs font-medium text-slate-100">
            <CornerDownLeft className="h-3.5 w-3.5 text-sky-400 rotate-180" />
            <span>برای خروج از برنامه، دوباره دکمه بازگشت را بزنید</span>
          </div>
        </div>
      )}

      <MobileTabBar />
      <GlobalSearch open={isSearchOpen} onClose={() => setIsSearchOpen(false)} />
      <AddAccountModal open={isAddAccountOpen} onClose={() => setIsAddAccountOpen(false)} />

      {/* Deploy modal — lazy chunk, mounted on first open, kept mounted after
          so the form draft is preserved across close/reopen. */}
      {deployEverOpened && (
        <Suspense fallback={isDeployOpen ? <ModalFallback /> : null}>
          <DeployModalLazy isOpen={isDeployOpen} onClose={() => setIsDeployOpen(false)} />
        </Suspense>
      )}
    </div>
  );
};

export default function App() {
  // Reduced-motion is honored by the global CSS media query in index.css.
  return (
    <>
      <UpdatePrompt />
      <AuthGate>
        <HubProvider>
          <AppContent />
        </HubProvider>
      </AuthGate>
    </>
  );
}
