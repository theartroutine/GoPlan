import { useState, type FormEvent } from "react";
import { Plus, X } from "lucide-react";

import { samePoll, type PollDraft } from "@/features/trips/domain/polls";
import { useKeptDraft, useTripDrafts, type PollDraftFields } from "@/features/trips/presentation/trip-drafts";
import { Button } from "@/shared/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { FormErrorBanner } from "@/shared/ui/form-error-banner";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Textarea } from "@/shared/ui/textarea";
import { UnsavedChangesDialog } from "@/shared/ui/unsaved-changes-dialog";

type Props = {
  busy: boolean;
  error: string;
  onRetry?: () => void;
  // Closing keeps a started poll for later. Cancel asks before dropping it.
  onCancel: () => void;
  onCreate: (draft: PollDraft) => void;
};

function pollRequestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function started({ question, choices }: PollDraftFields) {
  return !!question.trim() || choices.length !== 2 || choices.some((choice) => !!choice.label.trim());
}

export function PollForm({ busy, error, onRetry, onCancel, onCreate }: Props) {
  const drafts = useTripDrafts();
  // The request ID stays with the draft so a retry replays a created poll.
  const [draft, setDraft] = useState<PollDraftFields>(() => drafts.get("poll") ?? {
    requestId: pollRequestId(), question: "", choices: [{ key: 0, label: "" }, { key: 1, label: "" }],
  });
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [invalid, setInvalid] = useState("");
  const { requestId: id, question: text, choices: fields } = draft;
  const dirty = started(draft);
  const finish = useKeptDraft("poll", dirty ? draft : null);

  function update(next: Partial<PollDraftFields>) {
    setDraft({ ...draft, ...next });
  }

  function discard() {
    finish();
    onCancel();
  }

  const message = onRetry ? error : invalid || error;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || onRetry) return;
    const question = text.trim();
    const choices = fields.map((field) => field.label.trim());
    if (!question || choices.some((label) => !label)) {
      setInvalid("Enter a question and fill in each choice.");
      return;
    }
    if (new Set(choices.map((value) => value.replace(/\s+/g, " ").toLowerCase())).size !== choices.length) {
      setInvalid("Enter distinct choices.");
      return;
    }
    setInvalid("");
    // This ID already created a poll with other content, even if that response
    // landed after a lookup. Changed content is a new poll. A lost response
    // keeps the ID, so a retry stays idempotent.
    const created = drafts.get("poll-created");
    const sent = { request_id: id, question, choices };
    if (created?.request_id === id && !samePoll(created, sent)) {
      sent.request_id = pollRequestId();
      setDraft({ ...draft, requestId: sent.request_id });
    }
    onCreate(sent);
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onCancel(); }}>
      <DialogContent showCloseButton={!busy} className="rounded-[14px] [&_button]:min-h-11">
        <DialogHeader className="text-left">
          <DialogTitle>New poll</DialogTitle>
          <DialogDescription>Add 2 to 10 choices. You can’t edit them after publishing. Results won’t change the itinerary.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <fieldset disabled={busy || !!onRetry} className="min-w-0 space-y-3">
            <Label htmlFor="poll-question">Question</Label>
            <Textarea id="poll-question" name="question" required maxLength={200} placeholder="Where should we spend Saturday?"
              value={text} onChange={(event) => update({ question: event.target.value })} />
            <p className="text-sm font-medium">Choices</p>
            {fields.map(({ key, label }, index) => (
              <div key={key} className="flex items-center gap-2">
                <Label htmlFor={`choice-${key}`} className="w-5 shrink-0 tabular-nums">
                  <span className="sr-only">Choice </span>{index + 1}
                </Label>
                <Input id={`choice-${key}`} name="choice" placeholder="Enter an option"
                  required maxLength={100} className="h-11" value={label}
                  onChange={(event) => update({
                    choices: fields.map((field) => field.key === key ? { key, label: event.target.value } : field),
                  })} />
                {fields.length > 2 && (
                  <Button type="button" variant="ghost" size="icon-lg" className="min-w-11" aria-label={`Remove choice ${index + 1}`}
                    onClick={() => update({ choices: fields.filter((field) => field.key !== key) })}><X /></Button>
                )}
              </div>
            ))}
            {fields.length < 10 && (
              <Button type="button" variant="outline" size="lg"
                onClick={() => update({ choices: [...fields, { key: Math.max(...fields.map((field) => field.key)) + 1, label: "" }] })}>
                <Plus />Add choice
              </Button>
            )}
          </fieldset>
          {message && <FormErrorBanner>{message}</FormErrorBanner>}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy}
              onClick={() => dirty ? setConfirmDiscard(true) : discard()}>Cancel</Button>
            {onRetry && <Button type="button" variant="outline" disabled={busy} onClick={onRetry}>Retry</Button>}
            <Button type="submit" disabled={busy || !!onRetry}>{busy ? "Please wait..." : "Create poll"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
      <UnsavedChangesDialog open={confirmDiscard} onCancel={() => setConfirmDiscard(false)}
        onDiscard={() => { setConfirmDiscard(false); discard(); }} />
    </Dialog>
  );
}
