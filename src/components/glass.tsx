import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useBackHandler } from '../context/HubContext';
import type { RailwayAccount, RailwayService } from '../types';

/** Animated number: counts toward the value on mount and on change.
 *  Respects prefers-reduced-motion by jumping straight to the value. */
export const CountUp: React.FC<{ value: number; decimals?: number; prefix?: string }> = ({
  value,
  decimals = 2,
  prefix = '$',
}) => {
  const [display, setDisplay] = useState(0);
  const fromRef = useRef(0);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      fromRef.current = value;
      setDisplay(value);
      return;
    }
    const from = fromRef.current;
    const start = performance.now();
    const duration = 900;
    const step = (t: number) => {
      const p = Math.min((t - start) / duration, 1);
      const eased = 1 - Math.pow(1 - p, 3);
      const current = from + (value - from) * eased;
      fromRef.current = current;
      setDisplay(current);
      if (p < 1) rafRef.current = requestAnimationFrame(step);
    };
    rafRef.current = requestAnimationFrame(step);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      fromRef.current = value;
    };
  }, [value]);

  return (
    <span className="tabular-nums">
      {prefix}
      {display.toFixed(decimals)}
    </span>
  );
};

/** Credit meter: green normally, amber under 15%, red under 5% / depleted. */
export const CreditBar: React.FC<{ remaining: number; limit: number }> = ({ remaining, limit }) => {
  const pct = Math.max(0, Math.min(100, (remaining / (limit || 1)) * 100));
  const tone = remaining <= 0 || pct < 5 ? 'bad' : pct < 15 || remaining < 0.5 ? 'warn' : '';
  return (
    <div className="credit-bar" aria-hidden="true">
      <i className={tone} style={{ width: `${pct}%` }} />
    </div>
  );
};

export type DotTone = 'ok' | 'warn' | 'bad' | 'off';

export const StatusDot: React.FC<{ tone: DotTone }> = ({ tone }) => (
  <span className={`dot-glow ${tone === 'ok' ? '' : tone}`} aria-hidden="true" />
);

export function accountDotTone(acc: RailwayAccount): DotTone {
  if (acc.creditRemaining <= 0 || acc.status === 'error' || acc.status === 'suspended') return 'bad';
  if (acc.creditRemaining < 0.5 || acc.status === 'rate_limited') return 'warn';
  return 'ok';
}

export function serviceDotTone(srv: RailwayService): DotTone {
  if (srv.status === 'crashed') return 'bad';
  if (srv.status === 'sleeping' || srv.status === 'deploying') return 'warn';
  if (srv.status === 'stopped') return 'off';
  return 'ok';
}

/** Real (external, not deleted) services of an account — same definition the
 *  old views used for counts. */
export function accountServices(acc: RailwayAccount): RailwayService[] {
  return (acc.projects || [])
    .filter((p) => !p.isDeletedOnRailway && p.isExternal)
    .flatMap((p) => p.services || []);
}

export interface SheetItem {
  label: string;
  danger?: boolean;
  disabled?: boolean;
  /** Keep the sheet open after click (two-step confirmations). */
  keepOpen?: boolean;
  onClick: () => void;
}

/** iOS-style action sheet: bottom sheet with grab handle on mobile,
 *  centered glass card on desktop. Used for every ⋯ overflow menu. */
export const ActionSheet: React.FC<{
  title?: string;
  items: SheetItem[];
  onClose: () => void;
}> = ({ title, items, onClose }) => {
  useBackHandler(true, onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Portal to <body>: the sheet is rendered inside service/account cards
  // whose hover transform would otherwise become the containing block for
  // this fixed overlay, making it jump between card-anchored and centered
  // positions as hover toggles.
  return createPortal(
    <div className="fixed inset-0 z-[1200] flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
      <div className="absolute inset-0 bg-black/65 backdrop-blur-[4px] sheet-scrim-anim" onClick={onClose} />
      <div className="relative w-full sm:w-[380px] max-w-full max-h-[92dvh] overflow-y-auto rounded-t-[30px] sm:rounded-[26px] glass-modal p-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-3 sheet-anim">
        <div className="mx-auto mb-2 h-[5px] w-[42px] rounded-full bg-white/35 sm:hidden" aria-hidden="true" />
        {title && (
          <div className="flex items-center justify-between px-2 pb-2">
            <span className="text-[13px] font-bold text-slate-100 truncate">{title}</span>
            <button
              type="button"
              onClick={onClose}
              className="rounded-full p-1 text-slate-400 hover:text-white hover:bg-white/10 transition shrink-0"
              title="بستن"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        <div className="space-y-0.5">
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              disabled={item.disabled}
              onClick={() => {
                if (!item.keepOpen) onClose();
                item.onClick();
              }}
              className={`flex w-full items-center rounded-2xl px-3.5 py-3 text-right text-[13.5px] font-medium transition disabled:opacity-50 ${
                item.danger
                  ? 'text-rose-300 hover:bg-rose-500/12 active:bg-rose-500/18'
                  : 'text-slate-100 hover:bg-white/[0.07] active:bg-white/[0.12]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
    </div>,
    document.body
  );
};
