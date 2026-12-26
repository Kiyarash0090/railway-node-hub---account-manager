import React from 'react';
import { X } from 'lucide-react';
import { formatBytes } from '../utils/sourceBundle';

/** Live progress of a source deploy/update, shared by the deploy banner,
 *  the deploy modal and the update-source modal. */
export interface SourceProgress {
  stage: 'reading' | 'bundling' | 'uploading' | 'forwarding' | 'building';
  /** Bytes transferred so far (upload stage) or read/bundled so far. */
  loaded?: number;
  /** Total bytes, when known. Absent = indeterminate bar. */
  total?: number;
  filesDone?: number;
  filesTotal?: number;
  bytesPerSec?: number;
}

export const SOURCE_STAGE_LABEL: Record<SourceProgress['stage'], string> = {
  reading: 'خواندن فایل‌ها',
  bundling: 'آماده‌سازی و فشرده‌سازی',
  uploading: 'آپلود سورس',
  forwarding: 'ارسال به Railway و در انتظار پاسخ',
  building: 'در حال بیلد روی Railway',
};

function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 60) return `${Math.ceil(seconds).toLocaleString('fa-IR')} ثانیه`;
  const m = Math.floor(seconds / 60);
  const s = Math.ceil(seconds % 60);
  return `${m.toLocaleString('fa-IR')} دقیقه${s ? ` و ${s.toLocaleString('fa-IR')} ثانیه` : ''}`;
}

/** Glass progress bar with stage, percent, size, speed and ETA. */
export const UploadProgressBar: React.FC<{
  progress: SourceProgress;
  onCancel?: () => void;
  compact?: boolean;
}> = ({ progress, onCancel, compact }) => {
  const { stage, loaded, total, filesDone, filesTotal, bytesPerSec } = progress;
  const pct =
    total && total > 0 && typeof loaded === 'number'
      ? Math.min(100, Math.round((loaded / total) * 100))
      : null;
  const eta =
    pct !== null && bytesPerSec && bytesPerSec > 0 && total && typeof loaded === 'number'
      ? formatEta((total - loaded) / bytesPerSec)
      : '';

  return (
    <div className={compact ? 'w-full' : 'w-full rounded-2xl glass-lite px-3.5 py-3'}>
      <div className="flex items-center gap-2 text-[11.5px]">
        <span className="font-bold text-slate-100">{SOURCE_STAGE_LABEL[stage]}</span>
        {pct !== null && (
          <span className="font-mono font-bold tabular-nums text-emerald-300" dir="ltr">
            {pct}%
          </span>
        )}
        <span className="flex-1" />
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="flex shrink-0 items-center gap-1 rounded-full border border-rose-400/35 bg-rose-500/10 px-2.5 py-1 text-[11px] font-semibold text-rose-300 transition hover:bg-rose-500/20 btn-press"
          >
            <X className="h-3 w-3" />
            لغو
          </button>
        )}
      </div>
      <div
        className="mt-2 h-2 overflow-hidden rounded-full bg-white/[0.09]"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? undefined}
        aria-label={SOURCE_STAGE_LABEL[stage]}
      >
        {pct !== null ? (
          <div
            className="h-full rounded-full bg-gradient-to-l from-[#d2f0a5] to-[#7fb83a] transition-[width] duration-200 ease-out"
            style={{ width: `${pct}%` }}
          />
        ) : (
          <div className="upload-indeterminate h-full w-1/3 rounded-full bg-gradient-to-l from-[#d2f0a5] to-[#7fb83a]" />
        )}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10.5px] text-slate-300/75 tabular-nums">
        {typeof loaded === 'number' && total ? (
          <span>
            {formatBytes(loaded)} از {formatBytes(total)}
          </span>
        ) : typeof loaded === 'number' && loaded > 0 ? (
          <span>{formatBytes(loaded)}</span>
        ) : null}
        {typeof filesDone === 'number' && filesTotal ? (
          <span>
            {filesDone.toLocaleString('fa-IR')} از {filesTotal.toLocaleString('fa-IR')} فایل
          </span>
        ) : null}
        {bytesPerSec && bytesPerSec > 0 ? <span>{formatBytes(bytesPerSec)}/ثانیه</span> : null}
        {eta ? <span>حدود {eta} مانده</span> : null}
      </div>
    </div>
  );
};

/** Tracks transfer speed from progress samples (smoothed). */
export class SpeedMeter {
  private lastAt = 0;
  private lastLoaded = 0;
  private speed = 0;

  sample(loaded: number): number {
    const now = performance.now();
    if (this.lastAt && now > this.lastAt && loaded >= this.lastLoaded) {
      const instant = ((loaded - this.lastLoaded) / (now - this.lastAt)) * 1000;
      this.speed = this.speed ? this.speed * 0.7 + instant * 0.3 : instant;
    }
    this.lastAt = now;
    this.lastLoaded = loaded;
    return this.speed;
  }
}
