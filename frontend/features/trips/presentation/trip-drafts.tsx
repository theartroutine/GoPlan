"use client";

import {
  createContext, useCallback, useContext, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode,
} from "react";

import type { SplitDraft } from "@/features/trips/domain/expense-split";
import type { PollDraft } from "@/features/trips/domain/polls";
import type { ExpenseDetailResponse } from "@/features/trips/domain/expenses-types";
import type { TripMemberItem } from "@/features/trips/domain/types";

// `owner` is the default assignee when the task was started, for the Cancel prompt.
export type TaskDraft = { title: string; assignee: string; owner: string; requestId: string };
export type PollDraftFields = { requestId: string; question: string; choices: { key: number; label: string }[] };
export type ProposalDraft = {
  requestId: string; currencyCode: string; title: string; total: string; notes: string;
  selected: string[]; split: SplitDraft; scanned: boolean;
};
export type ExpenseDraft = {
  requestId: string; currencyCode: string; roster: TripMemberItem[]; title: string; description: string;
  total: string; collectorId: string; selected: string[]; split: SplitDraft; scanned: boolean;
  // A recorded expense edit keeps the version it started from for the stale check.
  base: ExpenseDetailResponse | null;
};

// Proposals and recorded expenses never share a key.
type Drafts = {
  task: TaskDraft;
  poll: PollDraftFields;
  // The last poll this visit confirmed as created, so an edited resend is a new request.
  "poll-created": PollDraft;
  proposal: ProposalDraft;
  expense: ExpenseDraft;
  [edit: `expense-edit:${string}`]: ExpenseDraft;
};
export type DraftKey = keyof Drafts & string;
type Store = {
  get: <K extends DraftKey>(key: K) => Drafts[K] | null;
  set: <K extends DraftKey>(key: K, draft: Drafts[K] | null) => void;
  clear: (match: (key: DraftKey) => boolean) => void;
  has: (key: DraftKey) => boolean;
};

const DraftContext = createContext<Store | null>(null);

function useDraftStore(): Store {
  // Values live in memory only. Openers re-render when a draft starts or ends,
  // not on every keystroke.
  const values = useRef<Partial<Drafts>>({});
  const present = useRef(new Set<DraftKey>());
  const [keys, setKeys] = useState<ReadonlySet<DraftKey>>(() => new Set());
  return useMemo(() => {
    const sync = () => setKeys((current) => {
      const next = present.current;
      return next.size === current.size && [...next].every((key) => current.has(key)) ? current : new Set(next);
    });
    return {
      get: (key) => values.current[key] ?? null,
      set: (key, draft) => {
        if (draft) {
          values.current[key] = draft;
          present.current.add(key);
        } else {
          delete values.current[key];
          present.current.delete(key);
        }
        sync();
      },
      clear: (match) => {
        for (const key of present.current) {
          if (!match(key)) continue;
          delete values.current[key];
          present.current.delete(key);
        }
        sync();
      },
      has: (key) => keys.has(key),
    };
  }, [keys]);
}

// Mount inside the account, trip and membership boundary. Leaving that
// boundary, or a role change that remounts it, drops every draft.
export function TripDraftsProvider({ children }: { children: ReactNode }) {
  const store = useDraftStore();
  return <DraftContext.Provider value={store}>{children}</DraftContext.Provider>;
}

export function useTripDrafts(): Store {
  const local = useDraftStore();
  return useContext(DraftContext) ?? local;
}

// Mirror a dialog's fields while it is open. `null` means nothing worth keeping,
// including while a submission is in flight. The returned function drops this
// dialog's draft for good after a save or a discard.
export function useKeptDraft<K extends DraftKey>(key: K, draft: Drafts[K] | null) {
  const store = useTripDrafts();
  const done = useRef(false);
  const written = useRef<Drafts[K] | null>(null);
  const serialized = JSON.stringify(draft);
  const keep = useEffectEvent(() => {
    if (done.current) return;
    written.current = draft;
    store.set(key, draft);
  });
  useEffect(() => keep(), [key, serialized]);
  return useCallback(() => {
    done.current = true;
    // A save that lands after a lookup must not drop a newer draft.
    if (store.get(key) === written.current) store.set(key, null);
  }, [key, store]);
}
