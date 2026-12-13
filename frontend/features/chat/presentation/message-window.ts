import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { ChatMessage } from "@/features/chat/domain/types";
import { useChatReadingPosition, type ReadingPosition } from "./trip-chat-continuity";

const ESTIMATE = 80;
const BUFFER = 16;
const STICK_THRESHOLD = 80;

export function messageOffsets(messages: ChatMessage[], heights: Map<string, number>) {
  const offsets = [0];
  const indexes = new Map<string, number>();
  for (const [index, message] of messages.entries()) {
    indexes.set(message.id, index);
    offsets.push(offsets[index] + (heights.get(message.id) ?? ESTIMATE));
  }
  return { offsets, indexes };
}

// The last offset is the end of the list, never a row.
export function rowAt(offsets: number[], y: number) {
  let low = 0;
  let high = offsets.length - 1;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (offsets[mid] <= y) low = mid;
    else high = mid;
  }
  return low;
}

type Anchor = {
  id: string;
  within: number;
  inset?: number;
  followBottom?: number;
};
type VisibleRange = { first: string; last: string };

export function useMessageWindow(messages: ChatMessage[], {
  hasMoreOlder, isLoadingOlder, onLoadOlder,
}: { hasMoreOlder: boolean; isLoadingOlder: boolean; onLoadOlder: () => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const anchor = useRef<Anchor | null>(null);
  const position = useChatReadingPosition();
  const resume = useRef<ReadingPosition | null>(null);
  const requestedBefore = useRef<string | null>(null);
  const [heights, setHeights] = useState(() => new Map<string, number>());
  const { offsets, indexes } = useMemo(
    () => messageOffsets(messages, heights),
    [messages, heights],
  );
  const [view, setView] = useState<VisibleRange | null>(null);
  const [focused, setFocused] = useState<{ id: string; target: HTMLElement } | null>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const [drafts, setDrafts] = useState(() => new Set<string>());
  const focusTarget = useRef<string | null>(null);

  const count = messages.length;
  const first = view ? indexes.get(view.first) : undefined;
  const last = view ? indexes.get(view.last) : undefined;
  const start = Math.max(0, (first ?? count - BUFFER) - BUFFER);
  const end = first === undefined ? count : Math.min(count, (last ?? first) + BUFFER + 1);

  // Focus and unfinished forms must survive even a scrollbar jump across the room.
  const mounted = new Set<number>();
  for (let i = start; i < end; i++) mounted.add(i);
  for (const id of drafts) {
    const index = indexes.get(id);
    if (index !== undefined && messages[index].action_drafts.some(
      (draft) => draft.status === "NEEDS_INFO" || draft.status === "READY",
    )) mounted.add(index);
  }
  const pinned = focused === null ? undefined : indexes.get(focused.id);
  if (pinned !== undefined) mounted.add(pinned);
  const rows = [...mounted].sort((a, b) => a - b);

  function focusRow(id: string, target: HTMLElement) {
    setFocused({ id, target });
  }

  function pinDraft(id: string) {
    setDrafts((prev) => prev.has(id) ? prev : new Set(prev).add(id));
  }

  function showRow(index: number) {
    const id = messages[index].id;
    focusTarget.current = id;
    anchor.current = { id, within: 0 };
    setView({ first: id, last: id });
  }

  function cancelResume() {
    if (!resume.current) return;
    resume.current = null;
    if (position) position.current = null;
  }

  useLayoutEffect(() => {
    resume.current = position?.current ?? null;
  }, [position]);

  // Restore only from newly authorized history. Never loop on a failed page
  // or walk further back once we have passed a hidden or removed message.
  const oldest = messages[0];
  useEffect(() => {
    if (!resume.current || isLoadingOlder || !hasMoreOlder || !oldest) return;
    if (requestedBefore.current === oldest.id) return;
    requestedBefore.current = oldest.id;
    onLoadOlder();
  }, [oldest, isLoadingOlder, hasMoreOlder, onLoadOlder]);

  useLayoutEffect(() => {
    const el = scroller.current;
    const content = list.current;
    if (!el || !content || !count) {
      anchor.current = null;
      return;
    }

    const target = resume.current;
    if (target && indexes.has(target.id)) {
      anchor.current = target;
      resume.current = null;
    } else if (target && (!hasMoreOlder || Date.parse(oldest.created_at) < Date.parse(target.createdAt))) {
      cancelResume();
    }

    // Include the loader, sticky selection toolbar and responsive padding.
    const origin = () =>
      content.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;

    const elements = content.querySelectorAll<HTMLElement>("[data-chat-row]");
    const byId = new Map(Array.from(elements, (row) => [row.dataset.chatRow, row]));
    // Prepending the same sender can remove a label and tighten the first margin.
    // Keep the bubble itself in place. Jumps into a spacer only have estimated offsets.
    function bubbleInset(id: string) {
      const row = byId.get(id);
      const bubble = row?.querySelector("[data-chat-message-hover-region]");
      if (row && bubble) return bubble.getBoundingClientRect().top - row.getBoundingClientRect().top;
    }

    const remember = () => {
      if (el.clientHeight === 0) return;
      const y = el.scrollTop - origin();
      const index = rowAt(offsets, y);
      const id = messages[index].id;
      const maxScroll = el.scrollHeight - el.clientHeight;
      anchor.current = {
        id,
        within: y - offsets[index],
        inset: bubbleInset(id),
        followBottom: maxScroll - el.scrollTop < STICK_THRESHOLD ? maxScroll : undefined,
      };
      if (position && !resume.current) {
        position.current = anchor.current.followBottom === undefined
          ? { id, within: anchor.current.within, inset: anchor.current.inset, createdAt: messages[index].created_at }
          : null;
      }
      // Refill the buffer in batches instead of rendering on every scroll event.
      const bottom = rowAt(offsets, y + el.clientHeight);
      if (
        (start > 0 && index < start + BUFFER / 2) ||
        (end < count && bottom >= end - BUFFER / 2)
      ) {
        setView({ first: id, last: messages[bottom].id });
      }
    };

    let active = true;
    const measure = () => {
      if (!active) return;
      let updated: Map<string, number> | undefined;
      for (const row of elements) {
        const id = row.dataset.chatRow;
        const height = row.getBoundingClientRect().height;
        if (id && height && heights.get(id) !== height) {
          updated ??= new Map(heights);
          updated.set(id, height);
        }
      }
      if (updated) {
        setHeights(updated);
        return;
      }

      const saved = anchor.current;
      const index = saved && indexes.get(saved.id);
      const target = focused?.target;
      const moved = target !== lastFocus.current;
      lastFocus.current = target ?? null;
      if (moved && target === document.activeElement && target?.matches(":focus-visible")) {
        // A new Tab destination takes precedence over the previous reading position.
        target.scrollIntoView({ block: "nearest" });
      } else if (!saved || saved.followBottom !== undefined) {
        if (saved?.followBottom !== el.scrollHeight - el.clientHeight) el.scrollTop = el.scrollHeight;
      } else if (index != null) {
        const delta = saved.inset === undefined ? 0 : (bubbleInset(saved.id) ?? saved.inset) - saved.inset;
        const top = origin() + offsets[index] + saved.within + delta;
        if (Math.abs(top - el.scrollTop) > 0.5) el.scrollTop = top;
      }
      const row = focusTarget.current && byId.get(focusTarget.current);
      if (row) {
        const target = row.querySelector<HTMLElement>(
          "[data-message-select], [data-chat-message-hover-region][tabindex]",
        );
        focusTarget.current = null;
        (target ?? row).focus({ preventScroll: true });
      }
      remember();
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const row of elements) observer.observe(row, { box: "border-box" });
    el.addEventListener("scroll", remember, { passive: true });
    return () => {
      active = false;
      observer.disconnect();
      el.removeEventListener("scroll", remember);
    };
  });

  return { scroller, list, rows, offsets, start, end, focusRow, pinDraft, showRow, cancelResume };
}
