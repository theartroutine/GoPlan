"use client";

import { createContext, useContext, useState, type ReactNode } from "react";

type Choice = { scope: string; id: string } | null;
const Context = createContext<[Choice, (choice: Choice) => void] | null>(null);
const TodayContext = createContext<[boolean, (expanded: boolean) => void] | null>(null);

// Mounted inside the viewer, trip and membership boundary. Returning to
// Overview always resolves this ID against the newly authorized timeline.
export function OverviewRulerProvider({ children }: { children: ReactNode }) {
  const state = useState<Choice>(null);
  const today = useState(true);
  return (
    <Context.Provider value={state}>
      <TodayContext.Provider value={today}>{children}</TodayContext.Provider>
    </Context.Provider>
  );
}

export function useTodayDisclosure() {
  const fallback = useState(true);
  return useContext(TodayContext) ?? fallback;
}

export function useRulerChoice(scope: string) {
  const fallback = useState<Choice>(null);
  const [choice, setChoice] = useContext(Context) ?? fallback;
  return {
    selectedId: choice?.scope === scope ? choice.id : null,
    choose: (id: string | null) => setChoice(id ? { scope, id } : null),
  };
}
