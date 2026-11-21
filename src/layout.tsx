import { useCallback, useEffect, useRef, useState } from 'react';

/** The desktop layout's side panels: open or closed, and how wide, remembered on this device. */
export interface Panels {
  left: { open: boolean; w?: number };
  right: { open: boolean; w?: number };
}
const KEY = 'chief.panels';
const DEFAULT: Panels = { left: { open: true }, right: { open: true } };
/** Widths a panel may be dragged to; the chat in the middle always keeps at least CENTER_MIN. */
export const LIMITS = { left: [180, 420], right: [300, 680] } as const;
const CENTER_MIN = 420;

function read(): Panels {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (p && typeof p === 'object') return { left: { ...DEFAULT.left, ...p.left }, right: { ...DEFAULT.right, ...p.right } };
  } catch {
    /* private window, or nothing saved */
  }
  return DEFAULT;
}

export function usePanels() {
  const [panels, setPanels] = useState<Panels>(read);
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(panels));
    } catch {
      /* not saved: fine */
    }
  }, [panels]);
  const toggle = useCallback((side: 'left' | 'right') => setPanels((p) => ({ ...p, [side]: { ...p[side], open: !p[side].open } })), []);
  const setWidth = useCallback((side: 'left' | 'right', w: number | undefined) => setPanels((p) => ({ ...p, [side]: { ...p[side], w } })), []);

  // ⌘⌥S: the left sidebar. ⌘⌥M: Mission control on the right. (Ctrl+Alt elsewhere.)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.altKey && (e.metaKey || e.ctrlKey)) || e.shiftKey) return;
      if (e.code === 'KeyS') toggle('left');
      else if (e.code === 'KeyM') toggle('right');
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);

  /** CSS for the shell: the widths the user chose (the stylesheet has the defaults). */
  const style = {
    ...(panels.left.w ? { '--lw': `${panels.left.w}px` } : {}),
    ...(panels.right.w ? { '--rw': `${panels.right.w}px` } : {}),
  } as React.CSSProperties;
  const className = `${panels.left.open ? '' : 'left-closed'} ${panels.right.open ? '' : 'right-closed'}`;
  return { panels, toggle, setWidth, style, className };
}

/** The handle on a panel's inner edge: drag to resize, double-click for the default width. */
export function Resizer({ side, width, onWidth }: { side: 'left' | 'right'; width: number | undefined; onWidth: (w: number | undefined) => void }) {
  const start = useRef<{ x: number; w: number; other: number } | null>(null);
  const [active, setActive] = useState(false);
  return (
    <div
      className={`resizer resizer-${side} ${active ? 'on' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={side === 'left' ? 'Resize the sidebar' : 'Resize Mission control'}
      title="Drag to resize · double-click to reset"
      onPointerDown={(e) => {
        const panel = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect();
        const other = document.querySelector(side === 'left' ? '.mission' : '.sidebar')?.getBoundingClientRect().width ?? 0;
        start.current = { x: e.clientX, w: width ?? panel.width, other };
        e.currentTarget.setPointerCapture(e.pointerId);
        setActive(true);
        e.preventDefault();
      }}
      onPointerMove={(e) => {
        const s = start.current;
        if (!s) return;
        const dx = e.clientX - s.x;
        const [lo, hi] = LIMITS[side];
        const room = window.innerWidth - s.other - CENTER_MIN;
        onWidth(Math.round(Math.max(lo, Math.min(hi, room, s.w + (side === 'left' ? dx : -dx)))));
      }}
      onPointerUp={() => {
        start.current = null;
        setActive(false);
      }}
      onDoubleClick={() => onWidth(undefined)}
    />
  );
}

/** In the Mac app: pressing on an empty part of a top bar (marked data-drag) moves the window, and
 *  double-clicking it zooms, like a title bar. Buttons, links and fields in those bars work as usual. */
export function useWindowDrag() {
  useEffect(() => {
    const send = (type: string) => (window as any).webkit?.messageHandlers?.chief?.postMessage({ type });
    if (!(window as any).webkit?.messageHandlers?.chief) return;
    const onBar = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      return !!t?.closest('[data-drag]') && !t.closest('button, a, input, textarea, select, label, summary, [role="button"], [role="separator"], [data-no-drag]');
    };
    const down = (e: MouseEvent) => {
      if (e.button !== 0 || e.detail > 1 || !onBar(e)) return;
      send('drag');
    };
    const dbl = (e: MouseEvent) => onBar(e) && send('zoom');
    document.addEventListener('mousedown', down);
    document.addEventListener('dblclick', dbl);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('dblclick', dbl);
    };
  }, []);
}
