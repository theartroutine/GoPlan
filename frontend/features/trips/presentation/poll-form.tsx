import { useState, type FormEvent } from "react";
import { Plus, X } from "lucide-react";

import type { PollDraft } from "@/features/trips/domain/polls";
import { Button } from "@/shared/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { FormErrorBanner } from "@/shared/ui/form-error-banner";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Textarea } from "@/shared/ui/textarea";

type Props = {
  busy: boolean;
  error: string;
  onRetry?: () => void;
  onCancel: () => void;
  onCreate: (draft: PollDraft) => void;
};

function requestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function PollForm({ busy, error, onRetry, onCancel, onCreate }: Props) {
  const [id] = useState(requestId);
  const [fields, setFields] = useState([0, 1]);
  const [invalid, setInvalid] = useState("");

  const message = onRetry ? error : invalid || error;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || onRetry) return;
    const form = new FormData(event.currentTarget);
    const question = String(form.get("question")).trim();
    const choices = form.getAll("choice").map((value) => String(value).trim());
    if (!question || choices.some((label) => !label)) {
      setInvalid("Enter a question and fill in each choice.");
      return;
    }
    if (new Set(choices.map((value) => value.replace(/\s+/g, " ").toLowerCase())).size !== choices.length) {
      setInvalid("Enter distinct choices.");
      return;
    }
    setInvalid("");
    onCreate({ request_id: id, question, choices });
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
            <Textarea id="poll-question" name="question" required maxLength={200} placeholder="Where should we spend Saturday?" />
            <p className="text-sm font-medium">Choices</p>
            {fields.map((field, index) => (
              <div key={field} className="flex items-center gap-2">
                <Label htmlFor={`choice-${field}`} className="w-5 shrink-0 tabular-nums">
                  <span className="sr-only">Choice </span>{index + 1}
                </Label>
                <Input id={`choice-${field}`} name="choice" placeholder="Enter an option"
                  required maxLength={100} className="h-11" />
                {fields.length > 2 && (
                  <Button type="button" variant="ghost" size="icon-lg" className="min-w-11" aria-label={`Remove choice ${index + 1}`}
                    onClick={() => setFields(fields.filter((item) => item !== field))}><X /></Button>
                )}
              </div>
            ))}
            {fields.length < 10 && (
              <Button type="button" variant="outline" size="lg"
                onClick={() => setFields([...fields, Math.max(...fields) + 1])}><Plus />Add choice</Button>
            )}
          </fieldset>
          {message && <FormErrorBanner>{message}</FormErrorBanner>}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
            {onRetry && <Button type="button" variant="outline" disabled={busy} onClick={onRetry}>Retry</Button>}
            <Button type="submit" disabled={busy || !!onRetry}>{busy ? "Please wait..." : "Create poll"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
