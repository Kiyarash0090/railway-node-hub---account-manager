import React, { useEffect, useRef } from 'react';
import { Layers, Activity, BarChart3, Wallet, LucideIcon } from 'lucide-react';
import { useHubUI } from '../context/HubContext';
import { preloadTab } from '../lazyViews';
import { refract } from '../utils/liquidRefract';

interface TabItem {
  id: 'dashboard' | 'nodes' | 'metrics' | 'accounts';
  label: string;
  icon: LucideIcon;
  badge?: boolean;
}

export const MobileTabBar: React.FC = () => {
  const { activeTab, setActiveTab, hasLowCreditAccount } = useHubUI();
  const capsuleRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return refract(capsuleRef.current, { edge: 18, strength: 36 });
  }, []);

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
    <div
      data-no-swipe
      className="fixed left-3 right-3 sm:left-6 sm:right-6 sm:max-w-md sm:mx-auto z-50 lg:hidden bottom-[max(0.75rem,env(safe-area-inset-bottom))]"
    >
      <div ref={capsuleRef} className="rounded-full surface-bar p-1.5">
        <div className="relative grid grid-cols-4 items-center text-center">
          {/* Concentric sliding capsule indicator (no blur inside glass) */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-1/4 p-0.5 transition-transform duration-300 ease-[cubic-bezier(.3,1.4,.5,1)] will-change-transform"
            style={{ transform: `translate3d(${-activeIndex * 100}%, 0, 0)` }}
          >
            <div className="h-full w-full rounded-full bg-white/[0.16] shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]" />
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
                className={`relative z-10 flex min-h-[44px] flex-col items-center justify-center py-1.5 px-1 rounded-full transition-colors duration-150 focus:outline-none active:scale-95 ${
                  isActive ? 'text-white font-bold' : 'text-slate-300/80 hover:text-white'
                }`}
              >
                <Icon className={`h-4 w-4 transition-transform duration-200 ${isActive ? 'scale-105 text-sky-400' : ''}`} />
                <span className={`text-[10px] mt-0.5 leading-tight tracking-tight whitespace-nowrap ${isActive ? 'font-bold text-white' : ''}`}>
                  {tab.label}
                </span>
                {tab.badge && (
                  <span className="absolute top-1.5 end-3 z-20 h-1.5 w-1.5 rounded-full bg-rose-500 ring-2 ring-[#1c1c1e]" />
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
