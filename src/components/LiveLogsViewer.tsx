import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  Terminal,
  Play,
  Pause,
  Trash2,
  Download,
  Copy,
  Search,
  Check,
  Sparkles,
} from 'lucide-react';
import { useHubData, useHubLogs } from '../context/HubContext';
import { useDebouncedValue } from '../hooks/useDebouncedValue';

/** Lines rendered at once; the full buffer (capped at 301 in context) is
 *  still searched/filtered/copied — only rendering is windowed. */
const LOG_WINDOW = 100;

export const LiveLogsViewer: React.FC = () => {
  const { allServices, sendCustomAlert } = useHubData();
  const { logs, isStreamingLogs, setIsStreamingLogs, clearLogs, addLog } = useHubLogs();

  const [selectedService, setSelectedService] = useState<string>('all');
  const [selectedLevel, setSelectedLevel] = useState<string>('all');
  const [searchTerm, setSearchQuery] = useState<string>('');
  const [autoScroll, setAutoScroll] = useState<boolean>(true);
  const [copied, setCopied] = useState<boolean>(false);
  const [visibleCount, setVisibleCount] = useState<number>(LOG_WINDOW);
  const debouncedSearchTerm = useDebouncedValue(searchTerm);

  useEffect(() => {
    if (allServices.length === 0) return;
    if (selectedService !== 'all' && allServices.some((s) => s.name === selectedService)) return;
    setSelectedService(allServices[0].name);
  }, [allServices, selectedService]);

  const logsEndRef = useRef<HTMLDivElement>(null);
  const terminalContainerRef = useRef<HTMLDivElement>(null);

  const filteredLogs = useMemo(() => {
    return logs.filter((log) => {
      if (selectedService !== 'all' && log.serviceName !== selectedService) {
        return false;
      }
      if (selectedLevel !== 'all' && log.level !== selectedLevel) {
        return false;
      }
      if (debouncedSearchTerm) {
        const query = debouncedSearchTerm.toLowerCase();
        const matchMessage = log.message.toLowerCase().includes(query);
        const matchService = log.serviceName.toLowerCase().includes(query);
        if (!matchMessage && !matchService) return false;
      }
      return true;
    });
  }, [logs, selectedService, selectedLevel, debouncedSearchTerm]);

  useEffect(() => {
    setVisibleCount(LOG_WINDOW);
  }, [selectedService, selectedLevel, debouncedSearchTerm]);

  const visibleLogs = useMemo(
    () => filteredLogs.slice(-visibleCount),
    [filteredLogs, visibleCount]
  );
  const hiddenCount = filteredLogs.length - visibleLogs.length;

  // Follow the tail instantly while streaming — a smooth scroll restarted on
  // every appended line never settles and janks the terminal.
  useEffect(() => {
    if (autoScroll && logsEndRef.current) {
      logsEndRef.current.scrollIntoView({ behavior: 'auto' });
    }
  }, [visibleLogs, autoScroll]);

  const handleCopyLogs = () => {
    const text = filteredLogs
      .map((l) => `[${l.timestamp}] [${l.level.toUpperCase()}] [${l.serviceName}] ${l.message}`)
      .join('\n');
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownloadLogs = () => {
    const text = filteredLogs
      .map((l) => `[${l.timestamp}] [${l.level.toUpperCase()}] [${l.serviceName}] ${l.message}`)
      .join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `railway-hub-logs-${new Date().toISOString().slice(0, 10)}.log`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const triggerSimulatedError = () => {
    const targetService = allServices[0]?.name || 'api-gateway-v2';
    addLog({
      level: 'error',
      serviceName: targetService,
      message: `[FATAL] UnhandledPromiseRejection: Connection reset by peer at Socket.onTimeout (syscall connect: ECONNREFUSED 10.0.4.12:5432)`,
    });
    sendCustomAlert('خطای سرور و کانتینر', `سرویس ${targetService} با خطای ارتباط دیتابیس مواجه شد.`, 'critical', targetService);
  };

  const triggerSimulatedWarning = () => {
    const targetService = allServices[1]?.name || 'auto-poster-bot';
    addLog({
      level: 'warn',
      serviceName: targetService,
      message: `[TELEGRAM] Rate limit threshold reached for bot token. Backing off requests for 15 seconds.`,
    });
  };

  return (
    <div className="space-y-4 pb-20 lg:pb-8 w-full max-w-full overflow-hidden">

      {/* Header & Stream Control */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-base sm:text-xl font-black text-slate-100 flex items-center gap-2">
            <Terminal className="h-5 w-5 sm:h-6 sm:w-6 text-sky-400 shrink-0" />
            <span>کنسول لاگ زنده نودها</span>
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            مشاهده جریانی و بی‌درنگ لاگ‌های کانتینرها و بیلدها
          </p>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap w-full sm:w-auto justify-start sm:justify-end">
          <button
            onClick={() => setIsStreamingLogs(!isStreamingLogs)}
            className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition border btn-press ${
              isStreamingLogs
                ? 'bg-slate-100 text-slate-950 border-slate-100'
                : 'bg-white/[0.04] text-slate-200 border-white/[0.12] hover:bg-white/[0.09]'
            }`}
          >
            {isStreamingLogs ? (
              <>
                <Pause className="h-3.5 w-3.5" />
                توقف استریم
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5" />
                ادامه
              </>
            )}
          </button>

          <button
            onClick={handleCopyLogs}
            className="flex items-center gap-1 rounded-xl border border-white/[0.12] bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:text-white hover:border-white/25 transition btn-press"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            کپی
          </button>

          <button
            onClick={handleDownloadLogs}
            className="flex items-center gap-1 rounded-xl border border-white/[0.12] bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:text-white hover:border-white/25 transition btn-press"
          >
            <Download className="h-3.5 w-3.5" />
            دانلود
          </button>

          <button
            onClick={clearLogs}
            className="flex items-center gap-1 rounded-xl border border-white/[0.12] bg-white/[0.04] p-1.5 text-xs text-slate-400 hover:text-rose-400 hover:border-rose-400/35 transition btn-press"
            title="پاک‌سازی"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 rounded-2xl glass-panel p-2.5 max-w-full overflow-hidden">
        <div className="relative flex-1 min-w-0">
          <Search className="absolute right-3 top-2.5 h-4 w-4 text-slate-500" />
          <input
            type="text"
            placeholder="فیلتر متن لاگ (مثلا: error, GET)..."
            value={searchTerm}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full rounded-xl glass-input pr-9 pl-3 py-1.5 font-mono text-xs"
          />
        </div>

        <div className="grid grid-cols-3 sm:flex sm:items-center gap-2">
          <select
            value={selectedService}
            onChange={(e) => setSelectedService(e.target.value)}
            className="rounded-xl glass-input px-2 py-1.5 text-xs cursor-pointer truncate"
          >
            {allServices.length === 0 && <option value="all">— سرویسی موجود نیست —</option>}
            {allServices.map((s) => (
              <option key={s.id} value={s.name}>
                {s.name}
              </option>
            ))}
          </select>

          <select
            value={selectedLevel}
            onChange={(e) => setSelectedLevel(e.target.value)}
            className="rounded-xl glass-input px-2 py-1.5 text-xs cursor-pointer truncate"
          >
            <option value="all">همه سطوح</option>
            <option value="info">Info</option>
            <option value="warn">Warn</option>
            <option value="error">Error</option>
          </select>

          <label className="flex items-center justify-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none glass-well px-2 py-1.5 rounded-xl">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) => setAutoScroll(e.target.checked)}
              className="rounded accent-sky-400 h-3.5 w-3.5"
            />
            <span>اسکرول</span>
          </label>
        </div>
      </div>

      {/* Terminal View */}
      <div className="relative rounded-2xl glass-panel p-3 sm:p-5 font-mono overflow-hidden terminal-grid max-w-full">
        <div className="flex items-center justify-between border-b border-white/[0.08] pb-2.5 mb-2.5 text-xs text-slate-400">
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex items-center gap-1 shrink-0">
              <span className="h-2.5 w-2.5 rounded-full border border-white/25 bg-white/10" />
              <span className="h-2.5 w-2.5 rounded-full border border-white/25 bg-white/10" />
              <span className="h-2.5 w-2.5 rounded-full border border-white/25 bg-white/10" />
            </div>
            <span className="text-slate-100 font-semibold truncate text-[11px] sm:text-xs">railway-nodes.log</span>
            {isStreamingLogs && (
              <span className="hidden xs:flex items-center gap-1 text-[10px] text-emerald-400 shrink-0">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                Live
              </span>
            )}
          </div>

          <div className="text-[10px] sm:text-[11px] text-slate-400 tabular-nums shrink-0">
            {filteredLogs.length} لاگ
          </div>
        </div>

        <div
          ref={terminalContainerRef}
          className="max-h-[450px] min-h-[300px] overflow-y-auto space-y-1 text-xs leading-relaxed max-w-full"
          dir="ltr"
        >
          {hiddenCount > 0 && (
            <div className="flex justify-center pb-1" dir="rtl">
              <button
                type="button"
                onClick={() => setVisibleCount((c) => c + LOG_WINDOW)}
                className="rounded-lg border border-white/[0.12] bg-white/[0.04] px-3 py-1 text-[10px] font-semibold text-slate-300 hover:text-white hover:border-white/25 transition btn-press"
              >
                نمایش {Math.min(hiddenCount, LOG_WINDOW)} خط قدیمی‌تر ({hiddenCount} خط پنهان)
              </button>
            </div>
          )}
          {filteredLogs.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center text-slate-500">
              <Terminal className="h-8 w-8 mb-2 opacity-50" />
              <span>هیچ لاگی با این مشخصات یافت نشد.</span>
            </div>
          ) : (
            visibleLogs.map((log) => {
              const isError = log.level === 'error';
              const isWarn = log.level === 'warn';

              return (
                <div
                  key={log.id}
                  className={`group flex items-start gap-1.5 sm:gap-2.5 rounded-lg px-2 py-1 transition hover:bg-white/[0.05] max-w-full overflow-hidden break-all ${
                    isError
                      ? 'bg-rose-500/10 text-rose-200 border border-rose-500/25'
                      : isWarn
                      ? 'bg-amber-500/10 text-amber-200 border border-amber-500/25'
                      : 'text-slate-200'
                  }`}
                >
                  <span className="text-slate-500 shrink-0 select-none text-[10px] tabular-nums">
                    {log.timestamp}
                  </span>

                  <span
                    className={`shrink-0 font-bold text-[10px] truncate max-w-[90px] ${
                      isError
                        ? 'text-rose-400'
                        : isWarn
                        ? 'text-amber-300'
                        : 'text-sky-300'
                    }`}
                  >
                    [{log.serviceName}]
                  </span>

                  <span className="break-all whitespace-pre-wrap">{log.message}</span>
                </div>
              );
            })
          )}
          <div ref={logsEndRef} />
        </div>

        {/* Quick Simulation Bar */}
        <div className="mt-3 pt-2.5 border-t border-white/[0.08] flex items-center justify-between text-xs flex-wrap gap-2">
          <span className="text-slate-400 flex items-center gap-1.5 text-[11px]">
            <Sparkles className="h-3.5 w-3.5 text-sky-400 shrink-0" />
            تست و شبیه‌سازی:
          </span>
          <div className="flex items-center gap-1.5">
            <button
              onClick={triggerSimulatedWarning}
              className="rounded-lg bg-white/[0.04] text-amber-300 border border-white/[0.12] px-2.5 py-1 text-[10px] hover:bg-white/[0.09] transition btn-press"
            >
              Warn
            </button>
            <button
              onClick={triggerSimulatedError}
              className="rounded-lg bg-white/[0.04] text-rose-300 border border-white/[0.12] px-2.5 py-1 text-[10px] hover:bg-white/[0.09] font-semibold transition btn-press"
            >
              Error & Alert
            </button>
          </div>
        </div>
      </div>

    </div>
  );
};
