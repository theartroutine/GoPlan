"use client";

import type { ReactNode } from "react";
import type { AIActionDraft } from "@/features/chat/domain/ai-action-drafts";
import { useTripContext } from "@/features/trips/presentation/trip-context";

import { ActionIcon } from "./action-icon";
import { Chip } from "./chip";
import { StatusPill } from "./status-pill";
import { activityDisplay } from "./renderers/timeline-activity-card";
import { actionNames, expenseRows } from "./review";

export function CardShell({ draft, children }: { draft: AIActionDraft; children: ReactNode }) {
  const { data } = useTripContext();
  const timeline = draft.action_type.startsWith("timeline.");
  const display = timeline ? activityDisplay(draft) : draft.display;
  const meta = draft.action_type.startsWith("expense.") ? expenseRows(draft, data) : display.meta;
  const action = actionNames[draft.action_type] ?? "Review action";
  const hero = display.hero;
  return (
    <div role="group" aria-label={action} className="mt-2 min-w-0 wrap-anywhere rounded-xl border border-border bg-card p-3 text-sm text-card-foreground sm:p-4">
      <div className="flex flex-wrap items-center gap-2">
        <ActionIcon icon={display.icon} />
        <span className={display.tone === "destroy" ? "flex-1 text-sm font-semibold text-destructive" : "flex-1 text-sm font-semibold text-foreground"}>
          {action}
        </span>
        <StatusPill status={draft.status} />
      </div>
      {display.title && <div className="mt-2 font-semibold leading-snug">{display.title}</div>}
      {hero?.kind === "amount" && (
        <div className="mt-1 flex flex-wrap items-baseline gap-x-2">
          <span className="text-xl font-semibold tabular-nums">{hero.value}</span>
          <span className="text-xs text-muted-foreground">{hero.currency}</span>
        </div>
      )}
      {display.chips?.length ? (
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
          {display.chips.map((chip, index) => <Chip key={index} {...chip} />)}
        </div>
      ) : null}
      {meta?.length ? (
        <dl className="mt-2 grid grid-cols-[fit-content(42%)_1fr] gap-x-3 gap-y-1 text-[0.8125rem]">
          {meta.map(({ label, value }, index) => (
            <div className="contents" key={index}>
              <dt className="text-muted-foreground">{label === "Target" ? "Original activity" : label}</dt>
              <dd className="min-w-0 whitespace-pre-wrap">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {timeline && data?.trip.timezone && (
        <p className="mt-2 text-xs text-muted-foreground">Trip time · {data.trip.timezone}</p>
      )}
      {children}
    </div>
  );
}
