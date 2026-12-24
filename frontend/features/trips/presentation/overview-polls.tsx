"use client";

import { useState } from "react";
import { Check, LockKeyhole, Pencil, Plus, RefreshCcw } from "lucide-react";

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

export function PollPanel({ tripId, terminal }: Props) {
  const { data, busy, error, feedback, load, save, creating, toggleForm, forgetDraft, hasDraft } = usePolls(tripId);
  const writable = data?.can_vote && !terminal;
  const manage = writable && data?.can_manage;
  return (
    <div className="mx-auto max-w-[1000px] space-y-4 pt-2 text-sm @rail/trip:pt-4">
      <header className="flex flex-wrap items-center gap-2 [&>button]:min-h-11">
        <h1 className="trip-page-title mr-auto">Polls</h1>
        <Button variant="outline" className="min-w-11" disabled={!!busy} onClick={() => void load()}>
          <RefreshCcw className={busy === "loading" ? "animate-spin motion-reduce:animate-none" : ""} />
          {error && !data ? "Retry" : <span className="sr-only sm:not-sr-only">Refresh polls</span>}
        </Button>
        {manage && data.polls.length < 30 && (
          <Button size="lg" disabled={!!busy} onClick={() => toggleForm(true)}>
            {hasDraft ? <><Pencil />Resume poll</> : <><Plus />New poll</>}
          </Button>
        )}
      </header>
      {data && (!writable || data.polls.some((poll) => !poll.closed)) && (
        <p className="text-muted-foreground">
          {writable ? "Pick one option or change your vote before voting closes."
            : terminal ? "This trip has ended. Polls are read-only." : "You can view results but can’t vote."}
        </p>
      )}
      {manage && data.polls.length >= 30 && <p>This trip has reached the limit of 30 polls.</p>}
      {error && !creating && <FormErrorBanner>{error}</FormErrorBanner>}
      <p role="status" className={busy === "loading" && !data ? "text-muted-foreground" : "sr-only"}>
        {busy === "loading" ? "Loading polls..." : busy ? "Saving..." : feedback}
      </p>
      {data?.polls.length === 0 && <p className="rounded-lg bg-muted/60 p-4">No polls yet. {manage
        ? "Create a poll to ask the group a question."
        : writable && "The captain can create a poll for the group."}</p>}
      {data?.polls.map((poll) => (
        <PollCard key={poll.id} poll={poll} busy={!!busy} writable={!!writable} manage={!!manage}
          onVote={(id) => save(() => vote(tripId, poll.id, id), "Vote saved.")}
          onClose={() => void save(() => closePoll(tripId, poll.id), "Voting closed.")} />
      ))}
      {creating && !terminal && (
        <PollForm busy={!!busy} error={error} onCancel={() => toggleForm(false)}
          onRetry={data ? undefined : load}
          onCreate={async (draft) => {
            const created = () => createPoll(tripId, draft).then((result) => {
              forgetDraft(draft);
              return result;
            });
            if (await save(created, "Poll created.")) toggleForm(false);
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
  onVote: (choiceId: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [savingChoice, setSavingChoice] = useState<string | null>(null);
  const leaders = pollLeaders(poll);
  const open = !poll.closed && writable;
  return (
    <article
      aria-labelledby={`question-${poll.id}`}
      className="space-y-3 border-t py-4 wrap-anywhere">
      <h2 id={`question-${poll.id}`} className="text-lg leading-snug font-semibold sm:text-xl">{poll.question}</h2>
      <div className="flex items-center justify-between gap-2">
        <p role="status" className="text-sm font-medium tabular-nums">
          <span className="sr-only">{poll.question} </span>
          {!open && <LockKeyhole aria-hidden className="mr-1 inline size-4" />}
          {poll.closed ? "Closed" : open ? "Open" : "Read-only"} · {poll.total} {poll.total === 1 ? "vote" : "votes"}
          {leaders.length > 1 && " · Tie"}
        </p>
        {open && manage && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="outline" className="min-h-11" disabled={busy}>Close voting</Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Close voting?</AlertDialogTitle>
                <AlertDialogDescription className="[overflow-wrap:anywhere]">
                  Voting on “{poll.question}” will end for everyone. This can’t be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter className="[&>button]:min-h-11">
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction disabled={busy} onClick={onClose}>Close poll</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>
      <ul className={open ? "space-y-2" : "space-y-4"}>
        {poll.choices.map((choice) => {
          const selected = choice.id === poll.my_choice_id;
          const percent = poll.total ? 100 * choice.votes / poll.total : 0;
          const row = (
            <>
              <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-medium">{choice.label}</span>
                {savingChoice === choice.id && <span aria-hidden className="text-[0.8125rem]">Saving…</span>}
                {selected && <span className="inline-flex items-center gap-1 text-[0.8125rem] font-semibold">
                  <Check aria-hidden className="size-4" /> Your vote
                </span>}
                {leaders.includes(choice) && (
                  <span className="text-[0.8125rem] text-muted-foreground">
                    {leaders.length > 1 ? "Tied for first" : open ? "Leading" : "Most votes"}
                  </span>
                )}
              </span>
              <span className="flex items-baseline justify-between gap-2 tabular-nums">
                <span className="text-[0.8125rem] text-muted-foreground">{choice.votes} {choice.votes === 1 ? "vote" : "votes"}</span>
                <strong className="w-12 text-right font-semibold">{Math.round(percent)}%</strong>
              </span>
              <span aria-hidden className="col-span-full h-1.5 overflow-hidden rounded-full bg-foreground/10">
                <span className={`block h-full rounded-full motion-safe:transition-[width] motion-safe:duration-200 ${selected ? "bg-primary" : "bg-muted-foreground"}`}
                  style={{ width: `${percent}%` }} />
              </span>
            </>
          );
          const style = "grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 text-left @max-[18rem]/trip:grid-cols-1";
          return (
            <li key={choice.id}>
              {open ? (
                <button type="button" aria-pressed={selected} aria-disabled={busy || selected}
                  onClick={async () => {
                    if (busy || selected) return;
                    setSavingChoice(choice.id);
                    try {
                      await onVote(choice.id);
                    } finally {
                      setSavingChoice(null);
                    }
                  }}
                  className={`${style} rounded-lg border p-3 hover:border-primary focus-visible:outline-2 focus-visible:outline-offset-2 aria-disabled:cursor-default ${selected ? "border-primary bg-muted/60" : "bg-card"}`}>{row}</button>
              ) : <div className={style}>{row}</div>}
            </li>
          );
        })}
      </ul>
    </article>
  );
}
