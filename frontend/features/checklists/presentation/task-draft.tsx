"use client";

import { createContext, useContext, useState, type ReactNode } from "react";

export type TaskDraft = { title: string; assignee: string; requestId: string };
const DraftContext = createContext<[TaskDraft | null, (draft: TaskDraft | null) => void] | null>(null);

// This provider lives inside the current user, trip and membership boundary.
// Only the unsent quick-add fields survive a lookup in another trip tab.
export function TaskDraftProvider({ children }: { children: ReactNode }) {
  const state = useState<TaskDraft | null>(null);
  return <DraftContext.Provider value={state}>{children}</DraftContext.Provider>;
}

export function useTaskDraft() {
  const local = useState<TaskDraft | null>(null);
  return useContext(DraftContext) ?? local;
}
