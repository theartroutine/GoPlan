import type { PollDraft, PollSnapshot } from "@/features/trips/domain/polls";
import { bff } from "@/shared/http/bff-client";

function path(tripId: string) {
  return `/api/trips/${tripId}/polls`;
}

export async function listPolls(tripId: string, signal: AbortSignal) {
  return (await bff.get<PollSnapshot>(path(tripId), { signal })).data;
}

export async function createPoll(tripId: string, draft: PollDraft) {
  return (await bff.post<PollSnapshot>(path(tripId), draft)).data;
}

export async function vote(tripId: string, pollId: string, choiceId: string) {
  return (await bff.post<PollSnapshot>(`${path(tripId)}/${pollId}/vote`, { choice_id: choiceId })).data;
}

export async function closePoll(tripId: string, pollId: string) {
  return (await bff.post<PollSnapshot>(`${path(tripId)}/${pollId}/close`, {})).data;
}
