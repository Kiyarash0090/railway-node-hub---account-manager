import React, { useState, useRef } from 'react';
import { MotionConfig } from 'motion/react';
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
      className="relative min-h-screen w-full max-w-full overflow-x-clip glass-canvas text-slate-100 antialiased selection:bg-sky-400/25 selection:text-white touch-pan-y flex flex-col"
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchCancel}
    >
      {/* Fixed ambient radial light blooms so frosted glass cards refract color & depth on scroll */}
      <div className="pointer-events-none fixed inset-0 z-0 overflow-hidden" aria-hidden="true">
        <div
          className="absolute -top-36 right-[6%] h-[480px] w-[480px] rounded-full"
          style={{
            background: 'radial-gradient(closest-side, rgba(56, 189, 248, 0.22), rgba(14, 165, 233, 0.06) 55%, transparent)',
          }}
        />
        <div
          className="absolute top-[28%] -left-28 h-[520px] w-[520px] rounded-full"
          style={{
            background: 'radial-gradient(closest-side, rgba(99, 102, 241, 0.18), rgba(56, 189, 248, 0.05) 58%, transparent)',
          }}
        />
        <div
          className="absolute -bottom-36 right-[22%] h-[460px] w-[540px] rounded-full"
          style={{
            background: 'radial-gradient(closest-side, rgba(14, 165, 233, 0.16), rgba(99, 102, 241, 0.04) 60%, transparent)',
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
          {activeTab === 'dashboard' && (
            <OverviewDashboard onOpenAddAccount={handleOpenAddAccount} />
          )}

          {activeTab === 'accounts' && (
            <AccountsManager onOpenDeploy={() => setIsDeployOpen(true)} />
          )}

          {activeTab === 'nodes' && (
            <NodesView onOpenDeploy={() => setIsDeployOpen(true)} />
          )}

          {activeTab === 'metrics' && <MetricsDashboard />}
        </div>
      </main>

      {/* Clean Minimal Footer */}
      <footer className="relative z-10 mx-auto w-full max-w-7xl px-3 sm:px-6 pb-24 lg:pb-8 pt-2">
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
        <div className="fixed bottom-24 inset-x-0 mx-auto w-fit z-[9999] pointer-events-none toast-anim px-4">
          <div className="flex items-center gap-2 rounded-xl glass-modal px-4 py-2.5 text-xs font-medium text-slate-100">
            <CornerDownLeft className="h-3.5 w-3.5 text-sky-400 rotate-180" />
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
    <MotionConfig reducedMotion="user">
      <AuthGate>
        <HubProvider>
          <AppContent />
        </HubProvider>
      </AuthGate>
    </MotionConfig>
  );
}
