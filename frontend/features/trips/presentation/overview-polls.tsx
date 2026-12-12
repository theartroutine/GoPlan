"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ChartNoAxesColumn, Check, ChevronDown, Plus, RefreshCcw } from "lucide-react";

import { pollLeaders, type TripPoll } from "@/features/trips/domain/polls";
import { closePoll, createPoll, vote } from "@/features/trips/infrastructure/polls-api";
import { PollForm } from "@/features/trips/presentation/poll-form";
import { usePolls } from "@/features/trips/presentation/use-polls";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/shared/ui/alert-dialog";
import { Button } from "@/shared/ui/button";
import { FormErrorBanner } from "@/shared/ui/form-error-banner";

type Props = { tripId: string; terminal: boolean };

export function OverviewPolls(props: Props) {
  const focused = useSearchParams()?.get("polls") === "1";
  const [open, setOpen] = useState(false);
  const expanded = open || focused;
  const toggle = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!focused) return;
    toggle.current?.focus({ preventScroll: true });
    toggle.current?.scrollIntoView?.({ block: "start" });
  }, [focused]);

  function togglePolls() {
    if (focused) {
      const url = new URL(window.location.href);
      url.searchParams.delete("polls");
      url.hash = "";
      window.history.replaceState(null, "", url);
    }
    setOpen(!expanded);
  }

  return (
    <section id="polls" aria-label="Trip polls" className="min-w-0 scroll-mt-28 rounded-xl border border-border/60 bg-card text-sm shadow-xs">
      <h2>
        <button ref={toggle} type="button" aria-expanded={expanded} onClick={togglePolls}
          className="flex w-full scroll-mt-28 items-center gap-3 rounded-xl p-4 text-left hover:bg-muted/50 focus-visible:ring-2 sm:p-5">
          <span className="rounded-lg bg-primary/10 p-2 text-primary"><ChartNoAxesColumn className="size-5" /></span>
          <span className="flex-1">
            <span className="block font-semibold">Polls</span>
            <span className="text-muted-foreground">Decide where to go and what to do</span>
          </span>
          <ChevronDown className={`size-4 transition-transform motion-reduce:transition-none ${expanded ? "rotate-180" : ""}`} />
        </button>
      </h2>
      {expanded && <PollPanel {...props} focusFrom={focused ? toggle : null} />}
    </section>
  );
}

function PollPanel({ tripId, terminal, focusFrom }: Props & {
  focusFrom: RefObject<HTMLButtonElement | null> | null;
}) {
  const { data, busy, error, feedback, load, save, creating, toggleForm } = usePolls(tripId);
  const writable = data?.can_vote && !terminal;
  const manage = writable && data?.can_manage;
  const panel = useRef<HTMLDivElement>(null);

  // The list can add several screens below the initial fragment scroll.
  useEffect(() => {
    const root = panel.current;
    if (!data || !root || document.activeElement !== focusFrom?.current) return;
    const target = root.querySelector<HTMLElement>("[data-awaiting-vote]");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: "start" });
  }, [data, focusFrom]);

  return (
    <div ref={panel} className="space-y-3 px-4 pb-4 sm:px-5 sm:pb-5">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="lg" disabled={!!busy} onClick={() => void load()}>
          <RefreshCcw className={busy === "loading" ? "animate-spin motion-reduce:animate-none" : ""} />
          {error && !data ? "Retry" : "Refresh polls"}
        </Button>
        {manage && data.polls.length < 30 && (
          <Button size="lg" disabled={!!busy} onClick={() => toggleForm(true)}>
            <Plus />New poll
          </Button>
        )}
      </div>
      {data && (
        <p className="text-muted-foreground">
          {writable ? "Choose one option per poll. You can change your vote until voting closes."
            : "This trip has ended. Polls are read-only."}
          {" "}Results don’t change the itinerary.
        </p>
      )}
      {manage && data.polls.length >= 30 && <p>This trip has reached the limit of 30 polls.</p>}
      {error && !creating && <FormErrorBanner>{error}</FormErrorBanner>}
      <p role="status" className="text-muted-foreground empty:hidden">
        {busy === "loading" ? "Loading polls..." : busy ? "Saving..." : feedback}
      </p>
      {data?.polls.length === 0 && <p className="rounded-lg bg-muted/60 p-4">No polls yet.</p>}
      {data?.polls.map((poll) => (
        <PollCard key={poll.id} poll={poll} busy={!!busy} writable={!!writable} manage={!!manage}
          onVote={(id) => void save(() => vote(tripId, poll.id, id), "Vote saved.")}
          onClose={() => void save(() => closePoll(tripId, poll.id), "Voting closed.")} />
      ))}
      {creating && !terminal && (
        <PollForm busy={!!busy} error={error} onCancel={() => toggleForm(false)}
          onRetry={data ? undefined : load}
          onCreate={async (draft) => {
            if (await save(() => createPoll(tripId, draft), "Poll created.")) toggleForm(false);
          }} />
      )}
    </div>
  );
}

function PollCard({ poll, busy, writable, manage, onVote, onClose }: {
  poll: TripPoll;
  busy: boolean;
  writable: boolean;
  manage: boolean;
  onVote: (choiceId: string) => void;
  onClose: () => void;
}) {
  const leaders = pollLeaders(poll);
  const open = !poll.closed && writable;
  return (
    <article tabIndex={-1} data-awaiting-vote={open && !poll.my_choice_id ? "" : undefined}
      className="scroll-mt-28 space-y-3 border-t pt-4 [overflow-wrap:anywhere] focus-visible:outline-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-muted-foreground">
          {poll.closed ? "Closed" : open ? "Open" : "Read-only"} · {poll.total} {poll.total === 1 ? "vote" : "votes"}
          {leaders.length > 1 && " · Tie"}
        </p>
        {open && manage && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="ghost" className="min-h-11" disabled={busy}>Close voting</Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Close voting?</AlertDialogTitle>
                <AlertDialogDescription className="[overflow-wrap:anywhere]">
                  Voting on “{poll.question}” will end for everyone. This can’t be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction disabled={busy} onClick={onClose}>Close poll</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>
      <h3 className="text-base font-semibold">{poll.question}</h3>
      <ul className="space-y-2">
        {poll.choices.map((choice) => {
          const selected = choice.id === poll.my_choice_id;
          const row = (
            <>
              <span aria-hidden className="absolute inset-y-0 left-0 bg-primary/10"
                style={{ width: `${poll.total ? 100 * choice.votes / poll.total : 0}%` }} />
              <span className="relative min-w-0 flex-1">
                {choice.label}
                {selected && <span className="block text-xs font-semibold"><Check className="inline size-3" /> Your vote</span>}
                {leaders.includes(choice) && <span className="block text-xs">{leaders.length > 1 ? "Tied for first" : open ? "Leading" : "Most votes"}</span>}
              </span>
              <span className="relative font-semibold tabular-nums">{choice.votes}<span className="sr-only">{choice.votes === 1 ? " vote" : " votes"}</span></span>
            </>
          );
          const style = `relative flex min-h-12 w-full items-center gap-2 overflow-hidden rounded-lg border px-3 py-2 text-left ${selected ? "border-primary" : ""}`;
          return (
            <li key={choice.id}>
              {open ? (
                <button type="button" aria-pressed={selected} aria-disabled={busy || selected}
                  onClick={() => { if (!busy && !selected) onVote(choice.id); }}
                  className={`${style} hover:border-primary focus-visible:ring-2`}>{row}</button>
              ) : <div className={style}>{row}</div>}
            </li>
          );
        })}
      </ul>
    </article>
  );
}
