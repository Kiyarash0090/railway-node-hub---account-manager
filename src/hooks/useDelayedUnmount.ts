import { useEffect, useRef, useState } from 'react';

/**
 * CSS replacement for AnimatePresence exit animations: keeps the element
 * mounted for `exitMs` after `open` flips false so the exit keyframes can
 * play, then unmounts. Returns [shouldRender, isExiting]; apply the exit
 * animation class while `isExiting` is true. Reopening mid-exit cancels the
 * unmount. With prefers-reduced-motion the exit is skipped entirely (the
 * global CSS already zeroes animation durations there).
 */
export function useDelayedUnmount(open: boolean, exitMs: number): [boolean, boolean] {
  const [shouldRender, setShouldRender] = useState(open);
  const [isExiting, setIsExiting] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (open) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setShouldRender(true);
      setIsExiting(false);
      return;
    }
    if (!shouldRender) return;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || exitMs <= 0) {
      setShouldRender(false);
      setIsExiting(false);
      return;
    }
    setIsExiting(true);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setShouldRender(false);
      setIsExiting(false);
    }, exitMs);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
    // shouldRender is read for the initial-closed case only; including it
    // would re-run the exit timer when it flips.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, exitMs]);

  return [shouldRender, isExiting];
}
