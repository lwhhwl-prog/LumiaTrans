import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

let cachedReducedMotion: boolean | null = null;
let reducedMotionMql: MediaQueryList | null = null;

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  if (cachedReducedMotion === null) {
    reducedMotionMql = window.matchMedia('(prefers-reduced-motion: reduce)');
    cachedReducedMotion = reducedMotionMql.matches;
    const onChange = (e: MediaQueryListEvent) => {
      cachedReducedMotion = e.matches;
    };
    if (typeof reducedMotionMql.addEventListener === 'function') {
      reducedMotionMql.addEventListener('change', onChange);
    }
  }
  return cachedReducedMotion;
}

/**
 * Localized cursor-tracked border spotlight + optional restrained 3D tilt.
 * Coalesces raw pointer coordinates and defers `getBoundingClientRect()` strictly
 * into requestAnimationFrame — zero synchronous layout thrashing, zero React re-renders.
 * NOTE: Keep tiltDeg = 0 on text-selection / input / reading cards!
 */
export function useSpotlightPointer<T extends HTMLElement = HTMLDivElement>(options?: {
  tiltDeg?: number;
}) {
  const tiltDeg = options?.tiltDeg ?? 0;
  const rafRef = useRef<number | null>(null);
  const activeElRef = useRef<T | null>(null);
  const pointerPosRef = useRef<{ clientX: number; clientY: number } | null>(null);

  const onPointerMove = useCallback(
    (e: React.PointerEvent<T>) => {
      if (e.pointerType === 'touch' || prefersReducedMotion()) return;
      activeElRef.current = e.currentTarget;
      pointerPosRef.current = { clientX: e.clientX, clientY: e.clientY };
      if (rafRef.current !== null) return;

      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        const target = activeElRef.current;
        const pos = pointerPosRef.current;
        if (!target || !pos) return;
        const rect = target.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;

        const x = pos.clientX - rect.left;
        const y = pos.clientY - rect.top;
        target.style.setProperty('--mx', `${x.toFixed(1)}px`);
        target.style.setProperty('--my', `${y.toFixed(1)}px`);
        target.style.setProperty('--spot-opacity', '1');

        if (tiltDeg > 0) {
          const nx = (x / rect.width - 0.5) * 2;
          const ny = (y / rect.height - 0.5) * 2;
          const rx = -ny * tiltDeg;
          const ry = nx * tiltDeg;
          target.style.transition = 'transform 120ms ease-out';
          target.style.transform = `perspective(1000px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`;
        }
      });
    },
    [tiltDeg],
  );

  const onPointerLeave = useCallback(
    (e: React.PointerEvent<T>) => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      pointerPosRef.current = null;
      const el = e.currentTarget;
      el.style.setProperty('--spot-opacity', '0');
      if (tiltDeg > 0) {
        el.style.transition = 'transform 460ms cubic-bezier(0.22, 1, 0.36, 1)';
        el.style.transform = 'perspective(1000px) rotateX(0deg) rotateY(0deg)';
      }
    },
    [tiltDeg],
  );

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  return { onPointerMove, onPointerLeave };
}

/**
 * Renders localized 1.5px cursor border highlight + subtle interior radial glow.
 * Parent element should be `position: relative` and wired with `useSpotlightPointer`.
 */
export const SpotlightOverlay: React.FC<{ className?: string }> = React.memo(({ className = '' }) => (
  <div aria-hidden="true" className={`gm-spotlight-overlay ${className}`}>
    <div className="gm-spotlight-inner" />
    <div className="gm-spotlight-border" />
  </div>
));

/**
 * State-driven orbiting conic border beam.
 * Strictly visible ONLY when `active` is true (paused when idle for zero GPU usage).
 */
export const BorderBeamOverlay: React.FC<{ active: boolean; className?: string }> = React.memo(
  ({ active, className = '' }) => (
    <div
      aria-hidden="true"
      className={`gm-beam-wrap ${active ? 'is-active' : ''} ${className}`}
    >
      <div className="gm-beam-halo" />
      <div className="gm-beam-ring" />
    </div>
  ),
);

/**
 * Measures `target`'s exact unscaled layout-box coordinates relative to `container`'s
 * padding edge. Immune to CSS `transform: scale(...)` / Framer Motion mount animations
 * on ancestors (unlike `getBoundingClientRect()`, which returns scaled viewport coordinates).
 */
function measureOffsetInContainer(container: HTMLElement, target: HTMLElement) {
  let x = 0;
  let y = 0;
  let el: HTMLElement | null = target;
  let reachedContainer = false;

  while (el && el !== container) {
    x += el.offsetLeft;
    y += el.offsetTop;
    const parent = el.offsetParent as HTMLElement | null;
    if (parent === container) {
      reachedContainer = true;
      break;
    }
    if (parent) {
      x += parent.clientLeft - parent.scrollLeft;
      y += parent.clientTop - parent.scrollTop;
    }
    el = parent;
  }

  if (reachedContainer) {
    return {
      x: Math.round(x - container.scrollLeft),
      y: Math.round(y - container.scrollTop),
      w: Math.round(target.offsetWidth),
      h: Math.round(target.offsetHeight),
    };
  }

  // Defensive fallback when container is not an offsetParent: normalize by live CSS scale
  const containerRect = container.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const scaleX = container.offsetWidth > 0 ? containerRect.width / container.offsetWidth : 1;
  const scaleY = container.offsetHeight > 0 ? containerRect.height / container.offsetHeight : 1;
  const safeScaleX = scaleX > 0.05 ? scaleX : 1;
  const safeScaleY = scaleY > 0.05 ? scaleY : 1;
  return {
    x: Math.round((targetRect.left - containerRect.left) / safeScaleX - container.clientLeft),
    y: Math.round((targetRect.top - containerRect.top) / safeScaleY - container.clientTop),
    w: Math.round(targetRect.width / safeScaleX),
    h: Math.round(targetRect.height / safeScaleY),
  };
}

/**
 * Restrained 2D-aware sliding elastic pill indicator.
 * Tracks the active `[data-pill-key="<activeKey>"]` inside `containerRef`,
 * glides smoothly on both single-row bars and multi-row grids with subtle
 * elastic stretch along the dominant motion axis (<=1.16) and spring settle.
 */
export function useElasticPill(
  containerRef: React.RefObject<HTMLElement | null>,
  activeKey: string,
  options?: {
    deps?: readonly unknown[];
  },
) {
  const pillRef = useRef<HTMLDivElement | null>(null);
  const prevPosRef = useRef<{ x: number; y: number } | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const extraDeps = options?.deps ?? [];

  const findActiveTarget = useCallback(
    (container: HTMLElement): HTMLElement | null => {
      const items = container.querySelectorAll<HTMLElement>('[data-pill-key]');
      for (const el of items) {
        if (el.dataset.pillKey === activeKey) return el;
      }
      return null;
    },
    [activeKey],
  );

  const syncPill = useCallback(
    (animate: boolean) => {
      const container = containerRef.current;
      const pill = pillRef.current;
      if (!container || !pill) {
        prevPosRef.current = null;
        return;
      }

      const target = findActiveTarget(container);
      if (!target) {
        pill.style.opacity = '0';
        prevPosRef.current = null;
        return;
      }

      const { x, y, w, h } = measureOffsetInContainer(container, target);
      if (w <= 0 || h <= 0) return;

      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }

      const reduced = prefersReducedMotion();
      const prev = prevPosRef.current;
      prevPosRef.current = { x, y };

      pill.style.opacity = '1';
      pill.style.height = `${h}px`;

      const dx = prev ? Math.abs(x - prev.x) : 0;
      const dy = prev ? Math.abs(y - prev.y) : 0;

      if (!animate || reduced || prev === null || (dx < 1 && dy < 1)) {
        pill.style.transition = 'none';
        pill.style.width = `${w}px`;
        pill.style.transform = `translate3d(${x}px, ${y}px, 0) scaleX(1) scaleY(1)`;
        return;
      }

      // Apply restrained stretch only along the dominant axis so vertical row switches in grids feel crisp
      let stretchX = 1;
      let stretchY = 1;
      if (dx >= dy) {
        stretchX = Math.min(1.16, 1 + dx / 460);
        stretchY = 1 / Math.sqrt(stretchX);
      } else {
        stretchY = Math.min(1.12, 1 + dy / 420);
        stretchX = 1 / Math.sqrt(stretchY);
      }

      // Phase 1: glide + gentle elastic stretch
      pill.style.transition =
        'transform 140ms cubic-bezier(0.22, 1, 0.36, 1), width 180ms cubic-bezier(0.22, 1, 0.36, 1)';
      pill.style.width = `${w}px`;
      pill.style.transform = `translate3d(${x}px, ${y}px, 0) scaleX(${stretchX.toFixed(3)}) scaleY(${stretchY.toFixed(3)})`;

      // Phase 2: spring settle back to 1:1 crisp proportions
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null;
        if (!pillRef.current) return;
        pillRef.current.style.transition =
          'transform 280ms cubic-bezier(0.34, 1.56, 0.64, 1), width 200ms cubic-bezier(0.22, 1, 0.36, 1)';
        pillRef.current.style.transform = `translate3d(${x}px, ${y}px, 0) scaleX(1) scaleY(1)`;
      }, 115);
    },
    [containerRef, findActiveTarget],
  );

  useLayoutEffect(() => {
    syncPill(prevPosRef.current !== null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncPill, ...extraDeps]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      prevPosRef.current = null;
      return;
    }

    let cancelled = false;
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            if (!cancelled) syncPill(false);
          })
        : null;
    if (ro) {
      ro.observe(container);
      const target = findActiveTarget(container);
      if (target) ro.observe(target);
    }

    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (!cancelled) syncPill(false);
      });
    }

    return () => {
      cancelled = true;
      ro?.disconnect();
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containerRef, findActiveTarget, syncPill, ...extraDeps]);

  return pillRef;
}

export const ElasticPillIndicator: React.FC<{
  pillRef: React.RefObject<HTMLDivElement | null>;
  variant?: 'segment' | 'accent';
  className?: string;
}> = React.memo(({ pillRef, variant = 'segment', className = 'rounded-lg' }) => (
  <div
    ref={pillRef}
    aria-hidden="true"
    style={{ opacity: 0 }}
    className={`gm-elastic-pill ${
      variant === 'accent' ? 'gm-elastic-pill--accent' : 'gm-elastic-pill--segment'
    } ${className}`}
  />
));
