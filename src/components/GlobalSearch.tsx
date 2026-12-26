import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Server, Wallet, X } from 'lucide-react';
import { useHubData, useHubUI, useBackHandler } from '../context/HubContext';
import { accountDotTone, accountServices, serviceDotTone, StatusDot } from './glass';

interface Result {
  key: string;
  kind: 'account' | 'service';
  title: string;
  subtitle: string;
  tone: 'ok' | 'warn' | 'bad' | 'off';
  accountId: string;
}

/** ⌘K command palette: search accounts, projects and services at once and
 *  jump straight into the owning account. */
export const GlobalSearch: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { accounts } = useHubData();
  const { setActiveAccountId, setActiveTab } = useHubUI();
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useBackHandler(open, onClose);

  useEffect(() => {
    if (open) {
      setQuery('');
      setHighlight(0);
      const t = window.setTimeout(() => inputRef.current?.focus(), 60);
      return () => window.clearTimeout(t);
    }
  }, [open ]);

  const results = useMemo<Result[]>(() => {
    const q = query.trim().toLowerCase();
    const out: Result[] = [];
    for (const acc of accounts) {
      if (
        !q ||
        acc.name.toLowerCase().includes(q) ||
        acc.email.toLowerCase().includes(q) ||
        (acc.tags || []).some((t) => t.toLowerCase().includes(q))
      ) {
        out.push({
          key: `acc-${acc.id}`,
          kind: 'account',
          title: acc.name,
          subtitle: `اکانت · ${acc.plan} · $${acc.creditRemaining.toFixed(2)} اعتبار`,
          tone: accountDotTone(acc),
          accountId: acc.id,
        });
      }
      if (q) {
        for (const srv of accountServices(acc)) {
          const domain = srv.domains?.[0]?.domain || '';
          if (
            srv.name.toLowerCase().includes(q) ||
            domain.toLowerCase().includes(q)
          ) {
            out.push({
              key: `srv-${srv.id}`,
              kind: 'service',
              title: srv.name,
              subtitle: `${acc.name}${domain ? ` · ${domain}` : ''}`,
              tone: serviceDotTone(srv),
              accountId: acc.id,
            });
          }
        }
      }
      if (out.length >= 30) break;
    }
    return out.slice(0, 30);
  }, [accounts, query]);

  if (!open) return null;

  const pick = (r: Result) => {
    setActiveAccountId(r.accountId);
    setActiveTab('account');
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[1300] flex items-start justify-center px-3 pt-[max(4.5rem,env(safe-area-inset-top))] sm:pt-[12vh]" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-[3px] sheet-scrim-anim" onClick={onClose} />
      <div className="relative w-full max-w-lg rounded-[26px] glass-modal p-3 modal-content-anim">
        <div className="flex items-center gap-2.5 rounded-2xl bg-white/[0.06] px-3.5 py-1">
          <Search className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setHighlight(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setHighlight((h) => Math.min(h + 1, results.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setHighlight((h) => Math.max(h - 1, 0));
              } else if (e.key === 'Enter' && results[highlight]) {
                pick(results[highlight]);
              } else if (e.key === 'Escape') {
                onClose();
              }
            }}
            placeholder="جستجوی اکانت، پروژه یا سرویس…"
            className="min-w-0 flex-1 bg-transparent py-2.5 text-[13.5px] text-slate-50 outline-none placeholder:text-slate-400"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-1 text-slate-400 hover:text-white hover:bg-white/10 transition shrink-0"
            title="بستن"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-2 max-h-[52vh] space-y-0.5 overflow-y-auto">
          {results.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400">
              چیزی با این مشخصات پیدا نشد
            </div>
          ) : (
            results.map((r, i) => (
              <button
                key={r.key}
                type="button"
                onMouseEnter={() => setHighlight(i)}
                onClick={() => pick(r)}
                className={`flex w-full items-center gap-3 rounded-2xl px-3.5 py-2.5 text-right transition ${
                  i === highlight ? 'bg-white/[0.09]' : ''
                }`}
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-white/[0.07] text-slate-300">
                  {r.kind === 'account' ? <Wallet className="h-4 w-4" /> : <Server className="h-4 w-4" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-semibold text-slate-50">{r.title}</span>
                  <span className="block truncate text-[11px] text-slate-300/70">{r.subtitle}</span>
                </span>
                <StatusDot tone={r.tone} />
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
