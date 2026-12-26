import React, { useEffect, useRef } from 'react';
import { Home, Settings, Wallet, LucideIcon } from 'lucide-react';
import { useHubUI, HubTab } from '../context/HubContext';
import { preloadTab } from '../lazyViews';
import { refract } from '../utils/liquidRefract';
import { navSection, useAttentionCount } from './Shell';

interface TabItem {
  id: HubTab;
  label: string;
  icon: LucideIcon;
}

/** Floating glass capsule nav (mobile): خانه / اکانت‌ها / تنظیمات with a
 *  sliding spring pill. Account detail and metrics highlight اکانت‌ها. */
export const MobileTabBar: React.FC = () => {
  const { activeTab, setActiveTab } = useHubUI();
  const attention = useAttentionCount();
  const capsuleRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return refract(capsuleRef.current, { edge: 18, strength: 36 });
  }, []);

  const tabs: TabItem[] = [
    { id: 'home', label: 'خانه', icon: Home },
    { id: 'accounts', label: 'اکانت‌ها', icon: Wallet },
    { id: 'settings', label: 'تنظیمات', icon: Settings },
  ];

  const section = navSection(activeTab);
  const activeIndex = Math.max(0, tabs.findIndex((t) => t.id === section));

  return (
    <div
      data-no-swipe
      className="fixed left-3 right-3 sm:left-6 sm:right-6 sm:max-w-md sm:mx-auto z-50 lg:hidden bottom-[max(0.75rem,env(safe-area-inset-bottom))]"
    >
      <div ref={capsuleRef} className="rounded-full surface-bar p-1.5">
        <div className="relative grid grid-cols-3 items-center text-center">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-1/3 p-0.5 transition-transform duration-[450ms] ease-[cubic-bezier(.34,1.4,.64,1)] will-change-transform"
            style={{ transform: `translate3d(${-activeIndex * 100}%, 0, 0)` }}
          >
            <div className="h-full w-full rounded-full bg-gradient-to-br from-[#d2f0a5]/95 to-[#96c855]/95 shadow-[inset_0_1px_0_rgba(255,255,255,0.7),0_6px_18px_rgba(120,170,55,0.4)]" />
          </div>

          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = section === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onTouchStart={() => preloadTab(tab.id)}
                onMouseEnter={() => preloadTab(tab.id)}
                onClick={() => setActiveTab(tab.id)}
                className={`relative z-10 flex min-h-[46px] flex-col items-center justify-center py-1.5 px-1 rounded-full transition-colors duration-200 focus:outline-none active:scale-95 ${
                  isActive ? 'text-[#16210a] font-bold' : 'text-slate-200/85 hover:text-white'
                }`}
              >
                <Icon className={`h-[18px] w-[18px] transition-transform duration-200 ${isActive ? 'scale-105' : ''}`} />
                <span className="text-[10.5px] mt-0.5 leading-tight tracking-tight whitespace-nowrap">
                  {tab.label}
                </span>
                {tab.id === 'home' && attention > 0 && (
                  <span className="absolute top-1.5 end-[22%] z-20 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-400 px-1 text-[9px] font-extrabold text-[#2a1e05] tabular-nums">
                    {attention}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
