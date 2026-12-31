import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";

type Panel = "sidebar" | "work-panel";

function remembered(key: string) {
  try {
    const px = Number(localStorage.getItem(key));
    if (Number.isFinite(px) && px > 0) return px;
  } catch {
    // Resizing does not require storage.
  }
}

/** The panel keeps its preferred width when the window temporarily narrows.
 * Only the divider renders during a drag, not the whole conversation. */
export function PanelDivider({ panel }: { panel: Panel }) {
  const left = panel === "sidebar";
  const key = "porta:width:" + panel;
  const min = left ? 200 : 304;
  const direction = left ? 1 : -1;
  const [preferred, setPreferred] = useState(() => remembered(key));
  const [room, setRoom] = useState(window.innerWidth);
  const [size, setSize] = useState(min);
  const drag = useRef<{
    id: number;
    x: number;
    from: number;
    room: number;
    bound: number;
    previous?: number;
  } | null>(null);

  // The list shares the whole window with chat and Work. Work shares
  // just the remaining space with chat.
  const limit = (room: number) =>
    Math.max(
      min,
      left
        ? Math.min(Math.max(320, Math.floor(room / 3)), room - 380)
        : room - 420,
    );
  const max = limit(room);
  const clamp = (px: number, bound = max) =>
    Math.min(bound, Math.max(min, Math.round(px)));
  // Input can arrive before ResizeObserver reports a new layout, for
  // example when dragging the other divider immediately afterwards.
  const bounds = (divider: HTMLElement) => {
    const room = divider.parentElement!.clientWidth;
    const bound = limit(room);
    const from = clamp(
      preferred ??
        document.getElementById(panel)!.getBoundingClientRect().width,
      bound,
    );
    return { room, bound, from };
  };

  useLayoutEffect(() => {
    const pane = document.getElementById(panel)!;
    const parent = pane.parentElement!;
    const measure = () => {
      const start = drag.current;
      if (start && start.room !== parent.clientWidth) {
        drag.current = null;
        setPreferred(start.previous);
      }
      setRoom(parent.clientWidth);
      setSize(Math.round(pane.getBoundingClientRect().width));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [panel]);

  const width = preferred === undefined ? undefined : clamp(preferred);
  const current = width ?? size;
  useLayoutEffect(() => {
    const style = document.getElementById(panel)!.style;
    if (width === undefined) style.removeProperty("--panel-width");
    else style.setProperty("--panel-width", width + "px");
  }, [panel, width]);

  // Persist a completed gesture, not every pixel.
  const commit = (next?: number) => {
    setPreferred(next);
    try {
      if (next === undefined) localStorage.removeItem(key);
      else localStorage.setItem(key, String(next));
    } catch {
      // The new width still applies until the panel closes.
    }
  };

  const resize = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (start?.id !== event.pointerId) return;
    const next = clamp(
      start.from + direction * (event.clientX - start.x),
      start.bound,
    );
    if (event.type === "pointermove") return setPreferred(next);
    drag.current = null;
    if (
      next !== start.from &&
      start.room === event.currentTarget.parentElement!.clientWidth
    )
      commit(next);
    else setPreferred(start.previous);
  };

  if (max === min) return null;
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-controls={panel}
      aria-label={left ? "Resize sidebar" : "Resize Work"}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={current}
      aria-valuetext={current + " pixels"}
      tabIndex={0}
      className="panel-divider"
      onDoubleClick={() => commit()}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary || drag.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          ...bounds(event.currentTarget),
          id: event.pointerId,
          x: event.clientX,
          previous: preferred,
        };
      }}
      onPointerMove={resize}
      onPointerUp={resize}
      onLostPointerCapture={(event) => {
        if (drag.current?.id !== event.pointerId) return;
        setPreferred(drag.current.previous);
        drag.current = null;
      }}
      onKeyDown={(event) => {
        const { bound, from } = bounds(event.currentTarget);
        let next: number;
        switch (event.key) {
          case "ArrowLeft":
            next = from - direction * 16;
            break;
          case "ArrowRight":
            next = from + direction * 16;
            break;
          case "Home":
            next = min;
            break;
          case "End":
            next = bound;
            break;
          case "Enter":
            event.preventDefault();
            commit();
            return;
          default:
            return;
        }
        event.preventDefault();
        // A blocked key at a temporary limit should not replace the saved width.
        const target = clamp(next, bound);
        if (target !== from) commit(target);
      }}
    />
  );
}
