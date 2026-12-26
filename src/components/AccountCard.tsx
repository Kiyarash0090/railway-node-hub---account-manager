import React, { useState } from 'react';
import { MoreHorizontal, Pin, Tag } from 'lucide-react';
import type { RailwayAccount } from '../types';
import { accountDotTone, CreditBar, StatusDot } from './glass';
import { AccountActionsSheet } from './AccountActions';

interface AccountCardProps {
  acc: RailwayAccount;
  serviceCount: number;
  idx?: number;
  onOpen: (accId: string) => void;
}

/** Minimal glass account card: status dot, name, plan, credit + bar, and a
 *  quiet service-count line. The ⋯ button opens the same account actions
 *  sheet as the detail page (rename, copy token, convert, region, delete)
 *  without navigating into the account. */
export const AccountCard = React.memo<AccountCardProps>(({ acc, serviceCount, idx = 0, onOpen }) => {
  const [sheetOpen, setSheetOpen] = useState(false);
  const depleted = acc.creditRemaining <= 0;
  const low = !depleted && acc.creditRemaining < 0.5;
  const trialLabel =
    acc.isTrialing && typeof acc.trialDaysRemaining === 'number'
      ? `Trial · ${acc.trialDaysRemaining} روز مانده`
      : acc.plan;

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onOpen(acc.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(acc.id);
        }
      }}
      style={{ animationDelay: `${Math.min(idx * 40, 320)}ms` }}
      className="glass-lite glass-lite-hover item-enter w-full cursor-pointer rounded-[22px] p-4 text-right"
    >
      <div className="flex items-center gap-2.5">
        <StatusDot tone={accountDotTone(acc)} />
        <span
          className={`min-w-0 flex-1 truncate text-[14.5px] font-bold ${depleted ? 'text-rose-200' : 'text-slate-50'}`}
        >
          {acc.name}
        </span>
        {acc.pinned && (
          <span
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-lime-400/15 text-lime-300"
            title="سنجاق‌شده"
            aria-label="سنجاق‌شده"
          >
            <Pin className="h-3.5 w-3.5" fill="currentColor" />
          </span>
        )}
        <span className="chip-plan shrink-0">{trialLabel}</span>
        <button
          type="button"
          aria-label="گزینه‌های اکانت"
          title="گزینه‌های اکانت"
          onClick={(e) => {
            e.stopPropagation();
            setSheetOpen(true);
          }}
          onKeyDown={(e) => e.stopPropagation()}
          className="btn-glass flex h-8 w-8 shrink-0 items-center justify-center rounded-full btn-press"
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-3 flex items-baseline justify-between">
        <span
          className={`font-mono text-[17px] font-extrabold tabular-nums ${
            depleted ? 'text-rose-400' : low ? 'text-amber-300' : 'text-slate-50'
          }`}
        >
          ${acc.creditRemaining.toFixed(2)}
        </span>
        <span className="text-[11px] text-slate-300/70 tabular-nums">از ${acc.creditLimit}</span>
      </div>
      <div className="mt-2">
        <CreditBar remaining={acc.creditRemaining} limit={acc.creditLimit} />
      </div>

      <div className="mt-2.5 flex items-center gap-1.5 text-[11px] text-slate-300/70">
        <span className="tabular-nums">{serviceCount} سرویس</span>
        {depleted ? (
          <span className="font-bold text-rose-400">· اتمام موجودی</span>
        ) : low ? (
          <span className="font-medium text-amber-300">· کم‌اعتبار</span>
        ) : typeof acc.creditExpiresInDays === 'number' && acc.creditExpiresInDays <= 7 ? (
          <span className="tabular-nums">· {acc.creditExpiresInDays} روز تا انقضای اعتبار</span>
        ) : null}
      </div>

      {acc.tags && acc.tags.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5" title={acc.tags.join('، ')}>
          {acc.tags.slice(0, 4).map((t) => (
            <span key={t} className="chip-tag">
              <Tag className="h-3 w-3 shrink-0 opacity-80" />
              <span>{t}</span>
            </span>
          ))}
          {acc.tags.length > 4 && (
            <span className="chip-tag chip-tag-more tabular-nums">+{acc.tags.length - 4}</span>
          )}
        </div>
      )}
      {sheetOpen && <AccountActionsSheet acc={acc} onClose={() => setSheetOpen(false)} />}
    </div>
  );
});
