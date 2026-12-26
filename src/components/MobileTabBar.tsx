import React from 'react';
import { Layers, Activity, BarChart3, Wallet, LucideIcon } from 'lucide-react';
import { useHubUI } from '../context/HubContext';
import { preloadTab } from '../lazyViews';

interface TabItem {
  id: 'dashboard' | 'nodes' | 'metrics' | 'accounts';
  label: string;
  icon: LucideIcon;
  badge?: boolean;
}

export const MobileTabBar: React.FC = () => {
  const { activeTab, setActiveTab, hasLowCreditAccount } = useHubUI();

  const tabs: TabItem[] = [
    { id: 'dashboard', label: 'داشبورد', icon: Layers },
    { id: 'nodes', label: 'نودها', icon: Activity },
    { id: 'metrics', label: 'منابع', icon: BarChart3 },
    {
      id: 'accounts',
      label: 'اکانت‌ها',
      icon: Wallet,
      badge: hasLowCreditAccount,
    },
  ];

  const activeIndex = Math.max(0, tabs.findIndex((t) => t.id === activeTab));

  return (
    <div data-no-swipe className="fixed bottom-3 left-3 right-3 sm:left-6 sm:right-6 sm:max-w-md sm:mx-auto z-50 lg:hidden">
      <div className="rounded-2xl surface-bar p-1.5">
        <div className="relative grid grid-cols-4 items-center text-center">
          {/* Pure-CSS GPU sliding indicator — avoids motion layoutId white-square artifacts inside fixed backdrop-blur */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-1/4 p-0.5 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform"
            style={{ transform: `translate3d(${-activeIndex * 100}%, 0, 0)` }}
          >
            <div className="h-full w-full rounded-xl bg-gradient-to-b from-sky-400/25 to-sky-500/12 border border-sky-300/45 shadow-[inset_0_1px_0_rgba(255,255,255,0.32),0_4px_14px_-4px_rgba(56,189,248,0.32)]" />
          </div>

          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onTouchStart={() => preloadTab(tab.id)}
                onMouseEnter={() => preloadTab(tab.id)}
                onClick={() => setActiveTab(tab.id)}
                className={`relative z-10 flex flex-col items-center justify-center py-1.5 px-1 rounded-xl transition-colors duration-150 focus:outline-none ${
                  isActive ? 'text-white font-bold' : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                <Icon className={`h-4 w-4 transition-transform duration-150 ${isActive ? 'scale-105 text-sky-300' : ''}`} />
                <span className={`text-[10px] mt-0.5 leading-tight tracking-tight whitespace-nowrap ${isActive ? 'font-bold text-white' : ''}`}>
                  {tab.label}
                </span>
                {tab.badge && (
                  <span className="absolute top-1.5 right-2.5 z-20 h-1.5 w-1.5 rounded-full bg-rose-500 ring-2 ring-[#0d1018]" />
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
