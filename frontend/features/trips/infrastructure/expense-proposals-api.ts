import type {
  ExpenseProposal, ProposalDecision, SubmitProposal,
} from "@/features/trips/domain/expense-proposals";
import { bff } from "@/shared/http/bff-client";

function proposalsPath(tripId: string) {
  return `/api/trips/${tripId}/expense-proposals`;
}

export async function listProposals(tripId: string, signal: AbortSignal) {
  return (await bff.get<ExpenseProposal[]>(proposalsPath(tripId), { signal })).data;
}

export async function submitProposal(tripId: string, payload: SubmitProposal) {
  return (await bff.post<ExpenseProposal>(proposalsPath(tripId), payload)).data;
}

export async function decideProposal(tripId: string, proposalId: string, decision: ProposalDecision) {
  return (await bff.post<ExpenseProposal>(
    `${proposalsPath(tripId)}/${proposalId}/decision`, { decision },
  )).data;
}
