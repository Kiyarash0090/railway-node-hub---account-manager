import React, { useState, useRef } from 'react';
import { HubProvider, useHub, useBackHandler, HubTab } from './context/HubContext';
import { AuthGate } from './components/AuthGate';
import { Header } from './components/Header';
import { MobileTabBar } from './components/MobileTabBar';
import { OverviewDashboard } from './components/OverviewDashboard';
import { AccountsManager } from './components/AccountsManager';
import { NodesView } from './components/NodesView';
import { MetricsDashboard } from './components/MetricsDashboard';
import { DeployModal } from './components/DeployModal';
import { useMobileSwipe, MOBILE_NAV_TABS } from './hooks/useMobileSwipe';
import { CornerDownLeft } from 'lucide-react';

const AppContent: React.FC = () => {
  const { activeTab, setActiveTab, showExitToast } = useHub();

  const [isDeployOpen, setIsDeployOpen] = useState(false);
  const mainRef = useRef<HTMLElement>(null);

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
      className="min-h-screen w-full max-w-full overflow-x-clip glass-canvas text-white antialiased selection:bg-white/25 selection:text-white touch-pan-y flex flex-col"
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchCancel}
    >

      {/* Top Navbar */}
      <Header
        onOpenAddAccount={handleOpenAddAccount}
      />

      {/* Main Content Area with fluid swipe & slide transitions */}
      <main
        ref={mainRef}
        className="mx-auto w-full max-w-7xl flex-1 px-2.5 py-5 sm:px-6 overflow-x-clip"
      >
        <div key={activeTab} className={pageTransitionClass}>
          {activeTab === 'dashboard' && (
            <OverviewDashboard
              onOpenAddAccount={handleOpenAddAccount}
            />
          )}

          {activeTab === 'accounts' && (
            <AccountsManager
              onOpenDeploy={() => setIsDeployOpen(true)}
            />
          )}

          {activeTab === 'nodes' && (
            <NodesView onOpenDeploy={() => setIsDeployOpen(true)} />
          )}

          {activeTab === 'metrics' && <MetricsDashboard />}
        </div>
      </main>

      {/* Frosted Glass Footer */}
      <footer className="mx-auto w-full max-w-7xl px-2.5 sm:px-6 pb-24 lg:pb-6 pt-2">
        <div className="rounded-2xl border border-white/18 bg-black/50 backdrop-blur-2xl backdrop-saturate-150 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.18),0_12px_36px_rgba(0,0,0,0.75)] px-4 sm:px-6 py-3.5 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5 text-center sm:text-right">
            <span dir="ltr" className="font-bold text-white tracking-tight whitespace-nowrap">
              Railway Hub
            </span>
            <span className="text-white/30" aria-hidden="true">·</span>
            <span className="text-[11px] text-white/55">
              مدیریت متمرکز نودها و اکانت‌ها
            </span>
          </div>

          <nav aria-label="دسترسی سریع فوتر" className="flex flex-wrap items-center justify-center gap-4 text-[11px] font-medium text-white/60">
            <button
              type="button"
              onClick={() => navigateFromFooter('dashboard')}
              className={`hover:text-white transition-colors whitespace-nowrap ${activeTab === 'dashboard' ? 'text-white font-semibold' : ''}`}
            >
              داشبورد
            </button>
            <button
              type="button"
              onClick={() => navigateFromFooter('nodes')}
              className={`hover:text-white transition-colors whitespace-nowrap ${activeTab === 'nodes' ? 'text-white font-semibold' : ''}`}
            >
              نودها و سرویس‌ها
            </button>
            <button
              type="button"
              onClick={() => navigateFromFooter('metrics')}
              className={`hover:text-white transition-colors whitespace-nowrap ${activeTab === 'metrics' ? 'text-white font-semibold' : ''}`}
            >
              مصرف منابع
            </button>
            <button
              type="button"
              onClick={() => navigateFromFooter('accounts')}
              className={`hover:text-white transition-colors whitespace-nowrap ${activeTab === 'accounts' ? 'text-white font-semibold' : ''}`}
            >
              اکانت‌ها
            </button>
          </nav>
        </div>
      </footer>

      {/* Exit confirmation toast for Android/Mobile PWA at root history */}
      {showExitToast && (
        <div className="fixed bottom-24 inset-x-0 mx-auto w-fit z-[9999] pointer-events-none toast-anim px-4">
          <div className="flex items-center gap-2 rounded-2xl glass-modal px-4 py-2.5 text-xs font-medium text-white">
            <CornerDownLeft className="h-3.5 w-3.5 text-white rotate-180" />
            <span>برای خروج از برنامه، دوباره دکمه بازگشت را بزنید</span>
          </div>
        </div>
      )}

      {/* Mobile Tab Bar */}
      <MobileTabBar />

      {/* Modals */}
      <DeployModal isOpen={isDeployOpen} onClose={() => setIsDeployOpen(false)} />

    </div>
  );
};

export default function App() {
  return (
    <AuthGate>
      <HubProvider>
        <AppContent />
      </HubProvider>
    </AuthGate>
  );
}

