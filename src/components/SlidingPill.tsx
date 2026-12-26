import React, { useLayoutEffect, useRef, useState } from 'react';

interface SlidingPillProps {
  /** `data-pill-key` of the active child, or null to hide the pill. */
  activeKey: string | null;
  /** Classes for the pill itself (rounded/bg). Position/size are inline. */
  pillClassName?: string;
  /** Classes for the wrapper (must keep the children's original layout). */
  className?: string;
  children: React.ReactNode;
}

/**
 * Pure-CSS replacement for motion's `layoutId` sliding pill: one absolutely
 * positioned span measured against the active child (`data-pill-key`) and
 * moved with a transform/width transition whose easing approximates the
 * old spring (stiffness 460, damping 35 — slight overshoot, ~0.3s settle).
 * Children keep their own markup; the active child must have a transparent
 * background and its content raised (relative z-10) as before.
 */
export const SlidingPill: React.FC<SlidingPillProps> = ({
  activeKey,
  pillClassName = 'rounded-lg bg-slate-100',
  className,
  children,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<{ left: number; top: number; width: number; height: number } | null>(
    null
  );
  const [animate, setAnimate] = useState(false);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const measure = () => {
      if (activeKey === null) {
        setRect((prev) => prev); // keep last rect; opacity hides the pill
        return;
      }
      const el = container.querySelector<HTMLElement>(
        `[data-pill-key="${CSS.escape(activeKey)}"]`
      );
      if (!el) return;
      const next = {
        left: el.offsetLeft,
        top: el.offsetTop,
        width: el.offsetWidth,
        height: el.offsetHeight,
      };
      setRect((prev) =>
        prev &&
        prev.left === next.left &&
        prev.top === next.top &&
        prev.width === next.width &&
        prev.height === next.height
          ? prev
          : next
      );
    };

    measure();
    // Enable the transition only after the first placement so the pill does
    // not slide in from the corner on mount (motion's layoutId didn't).
    const raf = requestAnimationFrame(() => setAnimate(true));

    const observer = new ResizeObserver(measure);
    observer.observe(container);
    container
      .querySelectorAll<HTMLElement>('[data-pill-key]')
      .forEach((el) => observer.observe(el));
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [activeKey, children]);

  const visible = activeKey !== null && rect !== null;

  return (
    <div ref={containerRef} className={`relative ${className || ''}`}>
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute left-0 top-0 ${pillClassName}`}
        style={{
          width: rect?.width ?? 0,
          height: rect?.height ?? 0,
          transform: `translate3d(${rect?.left ?? 0}px, ${rect?.top ?? 0}px, 0)`,
          opacity: visible ? 1 : 0,
          transition: animate
            ? 'transform 0.32s cubic-bezier(0.22, 1.25, 0.36, 1), width 0.32s cubic-bezier(0.22, 1.25, 0.36, 1), height 0.32s cubic-bezier(0.22, 1.25, 0.36, 1), opacity 0.15s ease'
            : 'none',
          willChange: 'transform, width',
        }}
      />
      {children}
    </div>
  );
};
