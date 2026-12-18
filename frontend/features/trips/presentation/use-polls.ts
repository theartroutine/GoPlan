import { useCallback, useState } from "react";

import { samePoll, type PollDraft, type PollSnapshot } from "@/features/trips/domain/polls";
import { listPolls } from "@/features/trips/infrastructure/polls-api";
import { extractApiErrorMessage, getApiErrorData, getApiErrorStatus } from "@/shared/http/api-errors";
import { useTripDrafts } from "./trip-drafts";
import { useTripPanel } from "./use-trip-panel";

export function usePolls(tripId: string) {
  const [creating, setCreating] = useState(false);
  const [feedback, setFeedback] = useState("");
  const drafts = useTripDrafts();
  // Lost access drops the unsent poll. Other failures keep it for later.
  const discard = useCallback(() => {
    setCreating(false);
    drafts.set("poll", null);
  }, [drafts]);
  const panel = useTripPanel(tripId, "polls", listPolls, discard);

  async function save(action: () => Promise<PollSnapshot>, message: string) {
    setFeedback("");
    const saved = await panel.write(action, (err) => {
      const status = getApiErrorStatus(err);
      if (status === 401 || status === 403 || status === 404 || status === 409) {
        // Do not offer another write until the server has reauthorized this list.
        if (status === 409) setCreating(false);
        else discard();
        panel.setData(null);
      }
      panel.setError(extractApiErrorMessage(getApiErrorData(err)) ?? "Could not confirm the change. Refresh or try again.");
    });
    if (saved) setFeedback(message);
    return saved;
  }

  function toggleForm(open: boolean) {
    setCreating(open);
    if (panel.data) panel.setError("");
  }

  // A created poll is never offered again, even if its response lands after a
  // lookup. A draft edited since it was sent stays.
  function forgetDraft(sent: PollDraft) {
    drafts.set("poll-created", sent);
    const kept = drafts.get("poll");
    if (kept && samePoll(sent, {
      request_id: kept.requestId, question: kept.question.trim(), choices: kept.choices.map(({ label }) => label.trim()),
    })) drafts.set("poll", null);
  }

  function load() {
    setFeedback("");
    return panel.load();
  }

  const error = panel.readError ? "Could not load polls." : panel.error;
  return {
    data: panel.data, busy: panel.busy, error, feedback, load, save, creating, toggleForm, forgetDraft,
    hasDraft: drafts.has("poll"),
  };
}
