import React, { Suspense, useEffect, useState, useRef } from 'react';
import { HubProvider, useHubUI, useBackHandler, HubTab } from './context/HubContext';
import { AuthGate } from './components/AuthGate';
import { Header } from './components/Header';
import { MobileTabBar } from './components/MobileTabBar';
import { UpdatePrompt } from './components/UpdatePrompt';
import {
  OverviewDashboardLazy,
  AccountsManagerLazy,
  NodesViewLazy,
  MetricsDashboardLazy,
  DeployModalLazy,
  preloadAllViewsIdle,
} from './lazyViews';
import { useMobileSwipe, MOBILE_NAV_TABS } from './hooks/useMobileSwipe';
import { CornerDownLeft, Loader2 } from 'lucide-react';

/** Shown only while a tab chunk is still in flight (first visit before the
 *  idle prefetch lands); sized like a content panel to avoid layout jump. */
const TabFallback: React.FC = () => (
  <div className="rounded-2xl glass-panel p-10 flex items-center justify-center gap-2 text-xs text-slate-400">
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
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    preloadAllViewsIdle();
  }, []);

  const openDeploy = () => {
    setDeployEverOpened(true);
    setIsDeployOpen(true);
  };

  // Mobile back button: closes DeployModal if open
  useBackHandler(isDeployOpen, () => setIsDeployOpen(false));

  // Keep directional animation class stable for the lifetime of each activeTab mount
  // so background context updates never swap className mid-animation.
  const lastAnimRef = useRef<{ tab: HubTab; animClass: string }>({
    tab: activeTab,
    animClass: 'page-transition',
  });
  if (lastAnimRef.current.tab !== activeTab) {
    const prevIndex = MOBILE_NAV_TABS.indexOf(lastAnimRef.current.tab);
    const nextIndex = MOBILE_NAV_TABS.indexOf(activeTab);
    const animClass =
      prevIndex !== -1 && nextIndex !== -1
        ? nextIndex > prevIndex
          ? 'page-transition-from-left'
          : 'page-transition-from-right'
        : 'page-transition';
    lastAnimRef.current = { tab: activeTab, animClass };
  }
  const pageTransitionClass = lastAnimRef.current.animClass;

  // Touch gesture support: swipe left/right between tabs on mobile
  const { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel } = useMobileSwipe({
    tabs: MOBILE_NAV_TABS,
    activeTab,
    onTabChange: setActiveTab,
    containerRef: mainRef,
    disabled: isDeployOpen,
  });

  const handleOpenAddAccount = () => {
    setActiveTab('accounts');
  };

  const navigateFromFooter = (tab: HubTab) => {
    setActiveTab(tab);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div
      className="relative min-h-screen w-full max-w-full overflow-x-clip glass-canvas text-slate-100 antialiased selection:bg-sky-400/25 selection:text-white touch-pan-y flex flex-col"
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchCancel}
    >
      {/* Fixed ambient radial light blooms so frosted glass bars refract olive/moss depth on scroll */}
      <div className="pointer-events-none fixed inset-0 z-0 overflow-hidden" aria-hidden="true">
        <div
          className="absolute -top-36 right-[6%] h-[480px] w-[480px] rounded-full"
          style={{
            background: 'radial-gradient(closest-side, rgba(107, 142, 35, 0.24), rgba(85, 107, 47, 0.08) 55%, transparent)',
          }}
        />
        <div
          className="absolute top-[28%] -left-28 h-[520px] w-[520px] rounded-full"
          style={{
            background: 'radial-gradient(closest-side, rgba(74, 93, 35, 0.22), rgba(107, 142, 35, 0.06) 58%, transparent)',
          }}
        />
        <div
          className="absolute -bottom-36 right-[22%] h-[460px] w-[540px] rounded-full"
          style={{
            background: 'radial-gradient(closest-side, rgba(132, 169, 60, 0.16), rgba(74, 93, 35, 0.05) 60%, transparent)',
          }}
        />
      </div>

      {/* Top Navbar */}
      <Header onOpenAddAccount={handleOpenAddAccount} />

      {/* Main Content Area with fluid swipe & slide transitions */}
      <main
        ref={mainRef}
        className="relative z-10 mx-auto w-full max-w-7xl flex-1 px-3 py-5 sm:px-6 sm:py-6 overflow-x-clip"
      >
        <div key={activeTab} className={pageTransitionClass}>
          <Suspense fallback={<TabFallback />}>
            {activeTab === 'dashboard' && (
              <OverviewDashboardLazy onOpenAddAccount={handleOpenAddAccount} />
            )}

            {activeTab === 'accounts' && (
              <AccountsManagerLazy onOpenDeploy={openDeploy} />
            )}

            {activeTab === 'nodes' && (
              <NodesViewLazy onOpenDeploy={openDeploy} />
            )}

            {activeTab === 'metrics' && <MetricsDashboardLazy />}
          </Suspense>
        </div>
      </main>

      {/* Clean Minimal Footer */}
      <footer className="relative z-10 mx-auto w-full max-w-7xl px-3 sm:px-6 pb-[max(6.5rem,calc(env(safe-area-inset-bottom)+5.5rem))] lg:pb-8 pt-2">
        <div className="border-t border-white/[0.08] pt-4 pb-2 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5 text-center sm:text-right">
            <span dir="ltr" className="font-bold text-slate-200 tracking-tight whitespace-nowrap">
              Railway Hub
            </span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="text-[11px] text-slate-400">
              مدیریت متمرکز نودها و اکانت‌ها
            </span>
          </div>

          <nav
            aria-label="دسترسی سریع فوتر"
            className="flex flex-wrap items-center justify-center gap-5 text-[11px] font-medium text-slate-400"
          >
            {(
              [
                { id: 'dashboard', label: 'داشبورد' },
                { id: 'nodes', label: 'نودها و سرویس‌ها' },
                { id: 'metrics', label: 'مصرف منابع' },
                { id: 'accounts', label: 'اکانت‌ها' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => navigateFromFooter(item.id)}
                className={`transition-colors duration-150 whitespace-nowrap hover:text-slate-100 focus:outline-none ${
                  activeTab === item.id ? 'text-sky-400 font-semibold' : ''
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>
        </div>
      </footer>

      {/* Exit confirmation toast for Android/Mobile PWA at root history */}
      {showExitToast && (
        <div className="fixed bottom-[max(5.5rem,calc(env(safe-area-inset-bottom)+4.75rem))] inset-x-0 mx-auto w-fit z-[9999] pointer-events-none toast-anim px-4">
          <div className="flex items-center gap-2 rounded-full glass-modal px-4 py-2.5 text-xs font-medium text-slate-100">
            <CornerDownLeft className="h-3.5 w-3.5 text-sky-400 rotate-180" />
            <span>برای خروج از برنامه، دوباره دکمه بازگشت را بزنید</span>
          </div>
        </div>
      )}

      {/* Mobile Tab Bar */}
      <MobileTabBar />

      {/* Modals — lazy chunk, mounted on first open, kept mounted after so
          the form draft is preserved across close/reopen exactly as before. */}
      {deployEverOpened && (
        <Suspense fallback={isDeployOpen ? <ModalFallback /> : null}>
          <DeployModalLazy isOpen={isDeployOpen} onClose={() => setIsDeployOpen(false)} />
        </Suspense>
      )}
    </div>
  );
};

export default function App() {
  // Reduced-motion is honored by the global CSS media query in index.css
  // (animation/transition durations collapse), as it was for motion via
  // MotionConfig reducedMotion="user".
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
