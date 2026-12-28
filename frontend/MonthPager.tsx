import { useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, TouchEvent } from 'react';
import { moveMonth, validMonth } from './data';
import type { Month } from './types';

interface Props {
  month: Month;
  step: number;
  page: string;
  enabled: boolean;
  onChange: (month: Month) => void;
  preview: (month: Month) => ReactNode;
  children: ReactNode;
}

interface Drag {
  x: number;
  y: number;
  width: number;
  horizontal: boolean;
  lastX: number;
  lastTime: number;
  velocity: number;
}

export function MonthPager({ month, step, page, enabled, onChange, preview, children }: Props) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const animation = useRef<Animation | null>(null);
  const [side, setSide] = useState(0);
  const adjacent = moveMonth(month, side * step);

  function reset() {
    drag.current = null;
    animation.current?.cancel();
    animation.current = null;
    if (track.current) track.current.style.transform = '';
    setSide(0);
  }

  useLayoutEffect(() => {
    reset();
    return () => animation.current?.cancel();
  }, [month, step, page, enabled]);

  function start(event: TouchEvent) {
    if (animation.current) return;
    if (!enabled || event.touches.length !== 1) return reset();
    if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) return;
    const { clientX: x, clientY: y } = event.touches[0];
    drag.current = { x, y, width: track.current!.clientWidth || window.innerWidth,
      horizontal: false, lastX: x, lastTime: event.timeStamp, velocity: 0 };
  }

  function move(event: TouchEvent) {
    const d = drag.current;
    if (!d) return;
    if (event.touches.length !== 1) return reset();
    const { clientX: x, clientY: y } = event.touches[0];
    const dx = x - d.x;
    if (!d.horizontal) {
      if (Math.hypot(dx, y - d.y) < 8) return;
      if (Math.abs(dx) < 1.5 * Math.abs(y - d.y)) return reset();
      d.horizontal = true;
    }
    const elapsed = event.timeStamp - d.lastTime;
    if (elapsed > 0) {
      const sample = (x - d.lastX) / elapsed;
      // Smooth jitter without carrying momentum through a pause.
      d.velocity = elapsed > 80 || d.lastX === d.x ? sample : 0.6 * sample + 0.4 * d.velocity;
      d.lastX = x;
      d.lastTime = event.timeStamp;
    }
    // Only mount a different preview when the drag changes direction.
    const direction = dx < 0 ? 1 : -1;
    if (direction !== side) setSide(direction);
    const offset = validMonth(moveMonth(month, direction * step))
      ? Math.max(-d.width, Math.min(dx, d.width)) : dx * 0.18;
    track.current!.style.transform = `translate3d(${offset}px, 0, 0)`;
  }

  function end(event: TouchEvent) {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (event.touches.length || !enabled) return reset();
    const { clientX: x, clientY: y } = event.changedTouches[0];
    const dx = x - d.x;
    if (!d.horizontal && Math.abs(dx) < 2 * Math.abs(y - d.y)) return reset();
    const direction = dx < 0 ? 1 : -1;
    const next = moveMonth(month, direction * step);
    const speed = event.timeStamp - d.lastTime < 80 ? -direction * d.velocity : 0;
    const advance = validMonth(next) && speed > -0.5 &&
      (Math.abs(dx) >= Math.min(96, d.width * 0.24) || (Math.abs(dx) >= 24 && speed > 0.5));
    function finish() {
      // Keep the destination in place until React commits the new month.
      if (advance) onChange(next);
      else reset();
    }
    const node = track.current!;
    if (!d.horizontal || !node.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return finish();
    if (advance) setSide(direction);
    const target = advance ? -direction * d.width : 0;
    const snap = node.animate([
      { transform: node.style.transform },
      { transform: `translate3d(${target}px, 0, 0)` },
    ], { duration: Math.max(120, 260 - Math.abs(speed) * 70), easing: 'cubic-bezier(.2,.75,.25,1)', fill: 'forwards' });
    animation.current = snap;
    snap.onfinish = () => { if (animation.current === snap) finish(); };
  }

  return <main className="page-shell" onTouchStart={start} onTouchMove={move} onTouchEnd={end} onTouchCancel={reset}>
    <div className="month-track" ref={track}>
      {children}
      {side !== 0 && validMonth(adjacent) && <div className="month-preview" inert aria-hidden="true" style={{ left: side * 100 + '%' }}>
        {preview(adjacent)}
      </div>}
    </div>
  </main>;
}
