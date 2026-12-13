import { useSearchParams } from "next/navigation";
import { useLayoutEffect, useRef, type ReactNode } from "react";

export function TripViewport({ path, children }: { path: string; children: ReactNode }) {
  // This stays inside the membership boundary. Never share a position across trips.
  const offsets = useRef(new Map<string, number>());
  const mainRef = useRef<HTMLElement>(null);
  const previous = useRef(path);
  const search = useSearchParams();
  const inDay = path.endsWith("/timeline") && !!(search?.has("day") || search?.has("activity"));
  const agenda = useRef<{ id: string; top: number } | null>(null);
  const origin = useRef<{ from: string; to: string; id: string; top: number } | null>(null);

  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const saved = origin.current;
    const fromAgenda = !inDay && path === previous.current ? agenda.current : null;
    const returning = saved?.from === window.location.href && saved.to === previous.current ? saved : fromAgenda;
    if (!inDay) agenda.current = null;
    if (saved && path !== saved.to) origin.current = null;
    if (previous.current !== path && !document.querySelector('[role="dialog"]')) {
      main.focus({ preventScroll: true });
    }
    previous.current = path;

    // A direct target owns its scroll. Only restore a lookup if the
    // same link is still present after the authorized timeline read.
    const top = returning?.top ?? (window.location.search || window.location.hash ? 0 : offsets.current.get(path) ?? 0);
    const restore = () => {
      if (returning) {
        const link = document.getElementById(returning.id);
        if (!link || !main.contains(link)) return false;
        if (document.activeElement === main || document.activeElement === document.body || fromAgenda) {
          link.focus({ preventScroll: true });
        }
      }
      main.scrollTop = top;
      return main.scrollTop >= top;
    };
    const content = main.firstElementChild;
    if (restore() || !content || typeof ResizeObserver === "undefined") return;

    // A tab may render a spinner while its authorized read finishes.
    const observer = new ResizeObserver(() => {
      if (restore()) observer.disconnect();
    });
    observer.observe(content);
    const cancel = () => observer.disconnect();
    const events = ["wheel", "touchstart", "pointerdown", "keydown"];
    for (const event of events) main.addEventListener(event, cancel);
    return () => {
      observer.disconnect();
      for (const event of events) main.removeEventListener(event, cancel);
    };
  }, [path, inDay]);

  return (
    <main
      id="main-content"
      ref={mainRef}
      tabIndex={-1}
      onClickCapture={(event) => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        const link = event.target instanceof Element ? event.target.closest("a[id]") : null;
        if (!(link instanceof HTMLAnchorElement) || link.origin !== location.origin) return;
        const top = event.currentTarget.scrollTop;
        if (path.endsWith("/overview")) {
          origin.current = { from: location.href, to: link.pathname, id: link.id, top };
        } else if (path.endsWith("/timeline") && link.id.startsWith("agenda-")) {
          agenda.current = { id: link.id, top };
        }
      }}
      onScroll={(event) => offsets.current.set(path, event.currentTarget.scrollTop)}
      className="min-h-0 min-w-0 flex-1 overflow-y-auto focus:outline-none"
    >
      {children}
    </main>
  );
}
