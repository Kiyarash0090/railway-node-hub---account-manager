import React, { useCallback, useEffect, useRef } from 'react';
import { HubTab } from '../context/HubContext';

export const MOBILE_NAV_TABS: readonly HubTab[] = ['dashboard', 'nodes', 'metrics', 'accounts'] as const;

interface UseMobileSwipeOptions {
  tabs?: readonly HubTab[];
  activeTab: HubTab;
  onTabChange: (tab: HubTab) => void;
  containerRef?: React.RefObject<HTMLElement | null>;
  disabled?: boolean;
}

interface TouchPoint {
  x: number;
  y: number;
  time: number;
  ignored: boolean;
  lockedAxis: 'horizontal' | 'vertical' | null;
  lastOffset: number;
}

/**
 * Detects fluid horizontal finger swipes between tabs on mobile devices.
 * In RTL layout (tabs ordered right-to-left: dashboard -> nodes -> metrics -> accounts):
 * - Swipe to Right (deltaX > 0): pulls in the tab on the left (next index: dashboard -> nodes -> metrics -> accounts)
 * - Swipe to Left (deltaX < 0): pulls in the tab on the right (previous index: accounts -> metrics -> nodes -> dashboard)
 * Uses direct DOM compositor transforms (no React re-renders during touchmove) for smooth 60/120fps feedback.
 */
export function useMobileSwipe({
  tabs = MOBILE_NAV_TABS,
  activeTab,
  onTabChange,
  containerRef,
  disabled = false,
}: UseMobileSwipeOptions) {
  const startRef = useRef<TouchPoint | null>(null);
  const rafRef = useRef<number | null>(null);
  const snapTimerRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (snapTimerRef.current !== null) {
      window.clearTimeout(snapTimerRef.current);
      snapTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => clearTimers();
  }, [clearTimers]);

  const clearContainerStylesImmediately = useCallback(() => {
    const el = containerRef?.current;
    if (!el) return;
    el.style.transition = 'none';
    el.style.transform = '';
    el.style.opacity = '';
  }, [containerRef]);

  const springContainerBack = useCallback(() => {
    const el = containerRef?.current;
    if (!el) return;
    el.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease-out';
    el.style.transform = 'translate3d(0, 0, 0)';
    el.style.opacity = '1';
    snapTimerRef.current = window.setTimeout(() => {
      if (containerRef?.current) {
        containerRef.current.style.transition = '';
        containerRef.current.style.transform = '';
        containerRef.current.style.opacity = '';
      }
      snapTimerRef.current = null;
    }, 230);
  }, [containerRef]);

  const onTouchStart = useCallback(
    (e: React.TouchEvent) => {
      clearTimers();

      if (disabled || e.touches.length !== 1) {
        startRef.current = null;
        clearContainerStylesImmediately();
        return;
      }

      const touch = e.touches[0];
      const target = e.target as HTMLElement | null;

      // Ignore if user touches an interactive control or horizontally scrollable container
      const scrollable = target?.closest('.overflow-x-auto, .overflow-x-scroll') as HTMLElement | null;
      const isScrollContainer = Boolean(scrollable && scrollable.scrollWidth > scrollable.clientWidth + 5);

      const ignored = Boolean(
        target?.closest(
          'input, textarea, select, pre, code, [data-no-swipe], [role="dialog"], [role="slider"]'
        ) || isScrollContainer
      );

      startRef.current = {
        x: touch.clientX,
        y: touch.clientY,
        time: Date.now(),
        ignored,
        lockedAxis: null,
        lastOffset: 0,
      };
    },
    [disabled, clearTimers, clearContainerStylesImmediately]
  );

  const onTouchMove = useCallback(
    (e: React.TouchEvent) => {
      const start = startRef.current;
      if (!start || start.ignored || disabled || e.touches.length !== 1) return;

      const touch = e.touches[0];
      const deltaX = touch.clientX - start.x;
      const deltaY = touch.clientY - start.y;
      const absX = Math.abs(deltaX);
      const absY = Math.abs(deltaY);

      if (!start.lockedAxis) {
        if (absX < 12 && absY < 12) return;
        if (absY >= absX * 0.9) {
          start.lockedAxis = 'vertical';
          return;
        }
        start.lockedAxis = 'horizontal';
      }

      if (start.lockedAxis !== 'horizontal') return;

      const currentIndex = tabs.indexOf(activeTab);
      const canMove =
        (deltaX > 0 && currentIndex < tabs.length - 1) ||
        (deltaX < 0 && currentIndex > 0);

      const factor = canMove ? 0.38 : 0.12;
      const offset = Math.max(-88, Math.min(88, deltaX * factor));
      const opacity = canMove ? 1 - Math.min(0.24, Math.abs(offset) / 340) : 1;
      start.lastOffset = offset;

      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
      }

      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        const el = containerRef?.current;
        if (!el || !startRef.current) return;
        el.style.transition = 'none';
        el.style.transform = `translate3d(${offset}px, 0, 0)`;
        el.style.opacity = String(opacity);
      });
    },
    [tabs, activeTab, disabled, containerRef]
  );

  const onTouchCancel = useCallback(() => {
    clearTimers();
    const hadDrag = Boolean(startRef.current && startRef.current.lastOffset !== 0);
    startRef.current = null;
    if (hadDrag) {
      springContainerBack();
    } else {
      clearContainerStylesImmediately();
    }
  }, [clearTimers, springContainerBack, clearContainerStylesImmediately]);

  const onTouchEnd = useCallback(
    (e: React.TouchEvent) => {
      clearTimers();
      const start = startRef.current;
      startRef.current = null;

      if (!start || start.ignored || disabled) {
        if (start && start.lastOffset !== 0) {
          springContainerBack();
        }
        return;
      }

      const touch = e.changedTouches[0];
      const deltaX = touch.clientX - start.x;
      const deltaY = touch.clientY - start.y;
      const elapsed = Date.now() - start.time;

      const absX = Math.abs(deltaX);
      const absY = Math.abs(deltaY);

      const isValidSwipe =
        start.lockedAxis !== 'vertical' &&
        absX >= 44 &&
        absX >= absY * 1.25 &&
        elapsed <= 650;

      const currentIndex = tabs.indexOf(activeTab);
      let nextIndex = currentIndex;

      if (isValidSwipe && currentIndex !== -1) {
        // Natural RTL swipe:
        // deltaX > 0 => finger swiped right => navigate to tab on the left (next index)
        // deltaX < 0 => finger swiped left => navigate to tab on the right (previous index)
        if (deltaX > 0 && currentIndex < tabs.length - 1) {
          nextIndex = currentIndex + 1;
        } else if (deltaX < 0 && currentIndex > 0) {
          nextIndex = currentIndex - 1;
        }
      }

      if (nextIndex !== currentIndex) {
        // Instantly clear drag transform so the incoming tab's slide-in animation plays cleanly without conflict
        clearContainerStylesImmediately();

        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          try {
            navigator.vibrate(10);
          } catch (err) {}
        }
        onTabChange(tabs[nextIndex]);
      } else if (start.lastOffset !== 0) {
        springContainerBack();
      }
    },
    [tabs, activeTab, onTabChange, disabled, clearTimers, clearContainerStylesImmediately, springContainerBack]
  );

  return {
    onTouchStart,
    onTouchMove,
    onTouchEnd,
    onTouchCancel,
  };
}
