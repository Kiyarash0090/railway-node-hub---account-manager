import React from 'react';
import type { RailwayAccount } from '../types';
import { accountDotTone, CreditBar, StatusDot } from './glass';

interface AccountCardProps {
  acc: RailwayAccount;
  serviceCount: number;
  idx?: number;
  onOpen: (accId: string) => void;
}

/** Minimal glass account card: status dot, name, plan, credit + bar, and a
 *  quiet service-count line. Everything else lives in the account detail. */
export const AccountCard = React.memo<AccountCardProps>(({ acc, serviceCount, idx = 0, onOpen }) => {
  const depleted = acc.creditRemaining <= 0;
  const low = !depleted && acc.creditRemaining < 0.5;
  const trialLabel =
    acc.isTrialing && typeof acc.trialDaysRemaining === 'number'
      ? `Trial · ${acc.trialDaysRemaining} روز مانده`
      : acc.plan;

  return (
    <button
      type="button"
      onClick={() => onOpen(acc.id)}
      style={{ animationDelay: `${Math.min(idx * 40, 320)}ms` }}
      className="glass-lite glass-lite-hover item-enter w-full rounded-[22px] p-4 text-right"
    >
      <div className="flex items-center gap-2.5">
        <StatusDot tone={accountDotTone(acc)} />
        <span
          className={`min-w-0 flex-1 truncate text-[14.5px] font-bold ${depleted ? 'text-rose-200' : 'text-slate-50'}`}
        >
          {acc.name}
        </span>
        <span className="chip-plan">{trialLabel}</span>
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
        {acc.tags && acc.tags.length > 0 && (
          <span className="min-w-0 truncate">· {acc.tags.join(' · ')}</span>
        )}
      </div>
    </button>
  );
});
