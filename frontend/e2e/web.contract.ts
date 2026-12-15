import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import axios from "axios";

import type { BffAuthResponse } from "@/features/auth/domain/types";
import { tokenManager } from "@/features/auth/infrastructure/token-manager";
import {
  bffAddReaction, bffListChatHistory, bffSendChatMessage, bffSyncChangedChatMessages,
} from "@/features/chat/infrastructure/chat-api";
import { bffAcceptRequest, bffFriendList, bffIncomingRequests, bffOutgoingRequests, bffSendRequest } from "@/features/friends/infrastructure/friends-api";
import { bffMarkRead, bffNotificationsList, bffUnreadCount } from "@/features/notifications/infrastructure/notifications-api";
import { compareTripBudget, getSettlementTransferRoleState, summarizeExpenseDashboard } from "@/features/trips/domain/expenses-money";
import { initialSplit, previewShares, previewSplit } from "@/features/trips/domain/expense-split";
import type { ExpenseProposal } from "@/features/trips/domain/expense-proposals";
import type { ExpenseResponse, MyPaymentsPage, SettlementTransfer } from "@/features/trips/domain/expenses-types";
import type { TripMemoryListResponse } from "@/features/trips/domain/memory-types";
import type { TripPhotoListResponse } from "@/features/trips/domain/photo-types";
import type { CreateActivityPayload } from "@/features/trips/domain/types";
import { decideProposal, listProposals, submitProposal } from "@/features/trips/infrastructure/expense-proposals-api";
import {
  confirmSettlementTransferReceived, createExpense, deleteExpense, finalizeSettlement, getExpenseDetail,
  getExpenseReport, getExpensesDashboard, getMyPayments, markSettlementTransferSent, setExpenseContribution, updateExpense,
} from "@/features/trips/infrastructure/expenses-api";
import { bffListTripMemories } from "@/features/trips/infrastructure/memories-api";
import { bffListTripPhotos, bffUploadTripPhotos } from "@/features/trips/infrastructure/photos-api";
import {
  acceptInvite, changeInviteLink, getInviteLink, previewInvite, type InvitePreview,
} from "@/features/trips/infrastructure/invite-link-api";
import {
  bffAcceptInvitation, bffCancelInvitation, bffCompleteTrip, bffCreateTimelineActivity, bffDeclineInvitation,
  bffGetInvitations, bffGetTimeline, bffGetTrip, bffGetTripCloseOut, bffLeaveTrip, bffListTrips,
  bffStartTrip, bffUpdateTimelineActivityStatus, bffUpdateTrip,
} from "@/features/trips/infrastructure/trips-api";
import { bff } from "@/shared/http/bff-client";

// The isolated Playwright worker runs the same web clients against Next.js.
// Node has no browser origin or cookie jar. Switch identities only between calls.
test.beforeEach(({ baseURL }) => {
  bff.defaults.baseURL = baseURL;
  bff.defaults.headers.common["X-Real-IP"] = "192.0.2.50";
});

test.afterEach(() => tokenManager.clear());

async function login(role: "captain" | "member" | "other" | "host" | "crew" | "guest" | "outsider") {
  tokenManager.clear();
  const { data } = await bff.post<BffAuthResponse>("/api/auth/login", {
    email: `contract-${role}@example.test`, password: "testpass123!",
  });
  tokenManager.set(data.access_token);
  return data.user.id;
}

async function tripId(name: string) {
  const { results } = await bffListTrips({ q: name });
  expect(results.map((trip) => trip.name)).toEqual([name]);
  return results[0].id;
}

// Never include an Axios request (authorization, cookies or invite body) in a diff.
async function expectError(request: Promise<unknown>, status: number, codeOrField: string) {
  try {
    await request;
  } catch (error) {
    if (!axios.isAxiosError<Record<string, unknown>>(error)) throw error;
    expect(error.response?.status).toBe(status);
    if (status === 400) {
      expect(error.response?.data?.[codeOrField]).toEqual([expect.any(String)]);
    } else {
      expect(error.response?.data?.error_code).toBe(codeOrField);
      expect(error.response?.data?.detail).toEqual(expect.any(String));
    }
    return;
  }
  throw new Error(`Expected HTTP ${status} with ${codeOrField}, but the request succeeded`);
}

test("filtered trips expose reusable cursors without DRF URLs", async () => {
  await login("captain");
  const filters = { q: "Lake & Hill", status: "PLANNING" } as const;
  const first = await bffListTrips(filters);
  expect(Object.keys(first).sort()).toEqual(["next", "previous", "results"]);
  expect(first.previous).toBeNull();
  expect(first.results).toHaveLength(20);
  if (!first.next) throw new Error("Missing next cursor");
  expect(first.next).not.toContain("://");

  const last = await bffListTrips({ ...filters, cursor: first.next });
  expect(last.next).toBeNull();
  if (!last.previous) throw new Error("Missing previous cursor");
  expect(last.previous).not.toContain("://");
  const back = await bffListTrips({ ...filters, cursor: last.previous });
  expect(back.results).toEqual(first.results);
  expect([...first.results, ...last.results].map((row) => row.name)).toEqual(
    Array.from({ length: 21 }, (_, index) => `Lake & Hill ${20 - index}`),
  );
  expect(last.results[0]).toMatchObject({
    status: "PLANNING", my_role: "CAPTAIN", member_count: 1, budget_estimate: null,
  });
});

test("timeline revalidation returns the current viewer's permissions and committed status", async () => {
  await login("captain");
  const id = await tripId("Group split");
  const { sections } = await bffGetTimeline(id);
  const { activity } = await bffCreateTimelineActivity(id, sections[0].id, {
    title: "Catch the bus", system_type: "TRANSPORTATION", time_mode: "AT_TIME",
    start_time: "09:00", assignee_scope: "EVERYONE", reminder_offsets_minutes: [30],
  });
  await login("member");
  const memberView = await bffGetTimeline(id);
  expect(memberView.permissions.can_edit_timeline).toBe(false);
  expect(memberView.sections[0].activities[0]).toMatchObject({
    id: activity.id, status: "UPCOMING", reminder_offsets_minutes: [30],
    capabilities: { can_edit: false, can_update_status: true },
  });
  expect(await bffUpdateTimelineActivityStatus(id, activity.id, { status: "IN_PROGRESS" }))
    .toEqual({ activity_id: activity.id, status: "IN_PROGRESS" });
  await login("captain");
  const captainView = await bffGetTimeline(id);
  expect(captainView.permissions.can_edit_timeline).toBe(true);
  expect(captainView.sections[0].activities[0].status).toBe("IN_PROGRESS");
  const deleted = await bff.delete(`/api/trips/${id}/timeline/activities/${activity.id}`);
  expect(deleted.status).toBe(200);
  expect(deleted.data).toEqual({});
  expect((await bffGetTimeline(id)).sections[0].activities).toEqual([]);
});

test("omitted participants split across all members, explicit ids select only those riders", async () => {
  const captain = await login("captain");
  const id = await tripId("Group split");
  const { members } = await bffGetTrip(id);
  const ids = members.map(({ user }) => user.id);
  expect(ids).toHaveLength(3);
  const payload = { title: "Tickets", total_amount: "10.01" };
  await expectError(createExpense(id, { ...payload, participant_ids: [] }), 400, "participant_ids");
  const name = "ế".repeat(119) + "🚕";
  await expectError(createExpense(id, { ...payload, title: name + "x" }), 400, "title");
  const all = await createExpense(id, payload);
  await expectError(updateExpense(id, all.id, { title: name + "x" }), 400, "title");
  expect(all.id).toEqual(expect.any(String));
  expect(all.created_at).toEqual(expect.any(String));
  expect(all).toMatchObject({
    ...payload, split_mode: "EQUAL", description: "", currency_code: "USD", locked_at: null,
  } satisfies Omit<ExpenseResponse, "id" | "created_at">);
  const detail = await getExpenseDetail(id, all.id);
  expect(detail).toMatchObject({
    ...payload, locked_at: null, paid_amount: "0.00", missing_amount: "10.01",
    collector: { id: captain }, permissions: { can_manage_expenses: true },
  });
  const shares = detail.participants.map(({ user_id, share_amount }) => [user_id, share_amount]);
  expect(shares).toEqual([...previewShares("10.01", "USD", ids)]);
  expect(shares.map(([, amount]) => amount)).toEqual(["3.34", "3.34", "3.33"]);

  const selected = [ids[2], captain];
  const ride = await createExpense(id, { ...payload, title: "Taxi", participant_ids: selected });
  const preview = previewSplit("10.01", "USD", ids, {
    ...initialSplit(), mode: "PERCENTAGE", PERCENTAGE: { [captain]: "25", [ids[1]]: "37.5", [ids[2]]: "37.5" },
  });
  const custom = await updateExpense(id, all.id, { ...preview.payload, expected_updated_at: detail.updated_at });
  expect(custom.split_mode).toBe("PERCENTAGE");
  expect(custom.participants.map((p) => p.percentage)).toEqual(["25", "37.5", "37.5"]);
  expect(custom.participants.map((p) => [p.user_id, p.share_amount])).toEqual([...preview.shares]);
  await expectError(updateExpense(id, all.id, {
    split_mode: "EQUAL", expected_updated_at: detail.updated_at,
  }), 409, "PARTICIPANT_CONFLICT");
  const duplicate = await createExpense(id, { ...payload, title: " " + name + " " });
  expect(duplicate.title).toBe(name);
  const deleted = await bff.delete(`/api/trips/${id}/expenses/${duplicate.id}`);
  expect(deleted.status).toBe(204);
  expect(deleted.data).toBe("");
  await expectError(getExpenseDetail(id, duplicate.id), 404, "EXPENSE_NOT_FOUND");
  await login("member");
  const subset = await getExpenseDetail(id, ride.id);
  expect(subset.permissions.can_manage_expenses).toBe(false);
  expect(subset.participants.map((row) => [row.user_id, row.share_amount])).toEqual([
    [captain, "5.01"], [ids[2], "5.00"],
  ]);
  await expectError(createExpense(id, payload), 403, "NOT_CAPTAIN");
  await expectError(updateExpense(id, all.id, {
    split_mode: "EQUAL", expected_updated_at: custom.updated_at,
  }), 403, "NOT_CAPTAIN");
  await expectError(bff.delete(`/api/trips/${id}/expenses/${all.id}`), 403, "NOT_CAPTAIN");
});

test("a private proposal becomes one paid expense only after captain approval", async () => {
  const captain = await login("captain");
  const payer = await login("member");

  // The member also leads "Expense retries", so these checks reuse this login and stay
  // under the shared login and per-user rate limits.
  const retries = await tripId("Expense retries");
  const retry = { title: "Taxi", total_amount: "40.00", request_id: randomUUID() };
  const saved = await createExpense(retries, retry);
  expect(await createExpense(retries, retry)).toEqual(saved);
  const stale = "2030-01-01T00:00:00Z";
  await expectError(
    setExpenseContribution(retries, saved.id, payer, { amount: "40.00", expected_updated_at: stale }),
    409, "PARTICIPANT_CONFLICT",
  );
  await expectError(deleteExpense(retries, saved.id, stale), 409, "PARTICIPANT_CONFLICT");
  expect(await getExpenseDetail(retries, saved.id)).toMatchObject({ paid_amount: "0.00", total_amount: "40.00" });

  const id = await tripId("Member proposal");
  const fare = { title: "Bus", description: "Airport", currency_code: "USD", total_amount: "5.01" };
  const payload = { ...fare, participant_ids: [payer, captain], request_id: randomUUID() };
  await expectError(submitProposal(id, { ...payload, title: "🚕".repeat(121) }), 400, "title");
  const pending = await submitProposal(id, payload);
  expect(pending).toMatchObject({
    ...fare, split_mode: "EQUAL", status: "PENDING", decided_by: null, decided_at: null, expense_id: null,
    proposer: { id: payer, display_name: "Member", identify_tag: "member#API001" },
    participants: [
      { id: captain, display_name: "Captain", identify_tag: "captain#API000", share_amount: "2.51" },
      { id: payer, display_name: "Member", identify_tag: "member#API001", share_amount: "2.50" },
    ],
  } satisfies Omit<ExpenseProposal, "id" | "created_at">);
  const list = () => listProposals(id, new AbortController().signal);
  expect(await submitProposal(id, payload)).toEqual(pending);
  expect(await list()).toEqual([pending]);
  await expectError(decideProposal(id, pending.id, "APPROVED"), 403, "PERMISSION_DENIED");
  await login("other");
  expect(await list()).toEqual([]);
  await login("captain");
  expect(await list()).toEqual([pending]);
  expect(await getExpensesDashboard(id)).toMatchObject({
    budget_estimate: null, expenses: [], expense_count: 0, next_cursor: null, summary: { total_amount: "0.00" },
  });
  expect(await getExpenseReport(id)).toMatchObject({ expenses: [], people: [], summary: { total_amount: "0.00" } });
  await bffUpdateTrip(id, { budget_estimate: "5.00" });
  const approved = await decideProposal(id, pending.id, "APPROVED");
  expect(approved).toMatchObject({
    id: pending.id, status: "APPROVED", decided_by: { id: captain },
    decided_at: expect.any(String), expense_id: expect.any(String),
  });
  await expectError(decideProposal(id, pending.id, "REJECTED"), 409, "PROPOSAL_CONFLICT");
  const dashboard = await getExpensesDashboard(id);
  expect(dashboard.budget_estimate).toBe("5.00");
  expect(compareTripBudget(dashboard, 3)).toMatchObject({
    spent: "$5.01", budget: { status: "Over budget", difference: "$0.01" },
  });
  expect(dashboard.expenses).toMatchObject([{
    id: approved.expense_id, collector: { id: payer }, paid_amount: "5.01", status: "FUNDED",
  }]);
  expect(dashboard).toMatchObject({
    expense_count: 1, expense_counts: { all: 1, attention: 0, missing: 0, overfunded: 0 }, next_cursor: null,
  });
  // An unchanged read revalidates through the BFF with the ETag and reuses the same copy.
  expect(await getExpensesDashboard(id)).toBe(dashboard);
  // Filters run in Django over the whole trip; totals still cover every expense.
  expect(await getExpensesDashboard(id, { filter: "missing" })).toMatchObject({
    expenses: [], expense_count: 1, summary: dashboard.summary,
  });
  expect((await getExpensesDashboard(id, { q: "member#API001", limit: 1 })).expenses).toMatchObject([
    { id: approved.expense_id },
  ]);
  const report = await getExpenseReport(id);
  expect(report.summary).toEqual(dashboard.summary);
  expect(report.people).toMatchObject([
    { user_id: captain, share_amount: "2.51", contributed_amount: "0.00", net_amount: "-2.51" },
    { user_id: payer, share_amount: "2.50", contributed_amount: "5.01", net_amount: "2.51" },
  ]);
});

test("settlement uses net balances and preserves only the departed payer's payment access", async () => {
  const payer = await login("member");
  const captain = await login("captain");
  const id = await tripId("Settlement");
  const review = () => bffGetTripCloseOut(id, new AbortController().signal);
  await expectError(review(), 409, "INVALID_STATUS_TRANSITION");
  await expectError(bffCompleteTrip(id), 409, "INVALID_STATUS_TRANSITION");
  await bffStartTrip(id);
  const before = await review();
  expect(before).toMatchObject({ expense_count: 0, total_amount: "0.00", settlement_finalized: false });
  await bffUpdateTrip(id, { budget_estimate: "11.20" });
  const expense = await createExpense(id, {
    title: "Cab", total_amount: "10.20", participant_ids: [captain, payer],
  });
  await expectError(finalizeSettlement(id), 409, "SETTLEMENT_UNDERFUNDED");
  await setExpenseContribution(id, expense.id, captain, { amount: "12.20" });
  const dashboard = await getExpensesDashboard(id);
  expect(dashboard.settlement).toBeNull();
  expect(dashboard.my_balance).toEqual({ balance: "7.10", surplus_held: "2.00" });
  expect(dashboard.member_balances).toEqual({
    [captain]: { balance: "5.10" }, [payer]: { balance: "-5.10" },
  });
  expect(summarizeExpenseDashboard(dashboard, captain).balance?.net).toBe("You would receive $5.10");
  await expectError(bffCompleteTrip(id), 409, "SETTLEMENT_REQUIRED");
  const settlement = await finalizeSettlement(id);
  await expectError(bffCompleteTrip(id, before.revision), 409, "CLOSE_OUT_CHANGED");
  expect(await review()).toMatchObject({ expense_count: 1, unsent: 1, awaiting_receipt: 0, settlement_finalized: true });
  expect(compareTripBudget(await getExpensesDashboard(id), 3)).toMatchObject({
    spent: "$10.20", budget: { status: "Remaining", difference: "$1.00" },
  });
  expect(settlement.status).toBe("FINALIZED");
  expect(settlement.transfers).toHaveLength(1);
  const [transfer] = settlement.transfers;
  expect(transfer.id).toEqual(expect.any(String));
  expect(transfer).toEqual({
    id: transfer.id, amount: "5.10",
    payer: { id: payer, display_name: "Member", identify_tag: "member#API001" },
    recipient: { id: captain, display_name: "Captain", identify_tag: "captain#API000" },
    payer_marked_sent_at: null, recipient_confirmed_at: null,
  } satisfies SettlementTransfer);
  await expectError(confirmSettlementTransferReceived(id, transfer.id), 409, "TRANSFER_NOT_SENT");
  await expectError(markSettlementTransferSent(id, transfer.id), 403, "NOT_TRANSFER_PAYER");

  await login("other");
  const payments = () => getMyPayments(0, 10, new AbortController().signal);
  expect(await payments()).toEqual({ count: 0, results: [] });
  await login("member");
  await expectError(review(), 403, "PERMISSION_DENIED");
  await bffLeaveTrip(id);
  await expectError(review(), 404, "TRIP_NOT_FOUND");
  await expectError(getExpensesDashboard(id), 404, "TRIP_NOT_FOUND");
  await expectError(getExpenseReport(id), 404, "TRIP_NOT_FOUND");
  const page = await payments();
  expect(page).toEqual({
    count: 1, results: [{ ...transfer, trip_id: id, trip_name: "Settlement", currency_code: "USD" }],
  } satisfies MyPaymentsPage);
  expect(getSettlementTransferRoleState(page.results[0], payer).canMarkSent).toBe(true);
  const sent = await markSettlementTransferSent(id, transfer.id);
  expect(sent.payer_marked_sent_at).toEqual(expect.any(String));
  expect(sent.recipient_confirmed_at).toBeNull();
  await login("captain");
  const incoming = (await payments()).results[0];
  const current = await review();
  expect(current).toMatchObject({ unsent: 0, awaiting_receipt: 1 });
  await bffCompleteTrip(id, current.revision);
  expect((await bffGetTrip(id)).trip.status).toBe("COMPLETED");
  expect(getSettlementTransferRoleState(incoming, captain)).toMatchObject({
    canMarkSent: false, canConfirmReceived: true,
  });
  const received = await confirmSettlementTransferReceived(id, transfer.id);
  expect(received.recipient_confirmed_at).toEqual(expect.any(String));
  expect(getSettlementTransferRoleState(received, captain).canConfirmReceived).toBe(false);
  const report = await getExpenseReport(id);
  expect(report.summary).toEqual(dashboard.summary);
  expect(report.settlement?.transfers).toEqual([received]);
  expect(report.people.find((row) => row.user_id === payer)).toMatchObject({ former: true, net_amount: "-5.10" });
  expect(report.people.find((row) => row.user_id === captain)).toMatchObject({
    contributed_amount: "12.20", surplus_held: "2.00", net_amount: "5.10",
  });
});

test("invite preview stays private and a revoked credential no longer grants membership", async () => {
  await login("captain");
  const id = await tripId("Private invitation");
  const signal = new AbortController().signal;
  expect(await getInviteLink(id, signal)).toEqual({ status: "none", version: null });
  const link = await changeInviteLink(id, "replace", null);
  if (link.status !== "active") throw new Error("Expected an active invitation");
  expect(link.expires_at).toEqual(expect.any(String));
  const member = await login("member");
  const preview = await previewInvite(link.credential, member, signal);
  expect(preview).toEqual({
    name: "Private invitation", expires_at: link.expires_at, member_trip_id: null,
  } satisfies InvitePreview);
  expect(await acceptInvite(link.credential, member)).toEqual({ trip_id: id });
  expect((await previewInvite(link.credential, member, signal)).member_trip_id).toBe(id);
  await expectError(changeInviteLink(id, "revoke", link.version), 403, "PERMISSION_DENIED");
  await login("captain");
  const revoked = await changeInviteLink(id, "revoke", link.version);
  expect(revoked.status).toBe("revoked");
  expect(Object.keys(revoked).sort()).toEqual(["expires_at", "status", "version"]);
  const other = await login("other");
  await expectError(previewInvite(link.credential, other, signal), 404, "INVITE_LINK_UNAVAILABLE");
  await expectError(acceptInvite(link.credential, other), 404, "INVITE_LINK_UNAVAILABLE");
});

test("only the current captain cancels a pending invitation, which then cannot be answered", async () => {
  // A separate address keeps these sign-ins outside the shared login budget.
  bff.defaults.headers.common["X-Real-IP"] = "192.0.2.250";
  await login("host");
  const id = await tripId("Direct invitation");
  const [invitation] = (await bffGetInvitations(id)).invitations;
  expect(invitation).toMatchObject({ status: "PENDING", invitee: { display_name: "Guest" } });
  await login("crew");
  await expectError(bffCancelInvitation(id, invitation.id), 403, "NOT_CAPTAIN");
  await login("host");
  expect(await bffCancelInvitation(id, invitation.id)).toEqual({ ...invitation, status: "CANCELLED" });
  expect((await bffGetInvitations(id)).invitations).toEqual([]);
  await expectError(bffCancelInvitation(id, invitation.id), 409, "INVITATION_ERROR");
  await login("guest");
  await expectError(bffAcceptInvitation(invitation.id), 409, "INVITATION_CANCELLED");
  await expectError(bffDeclineInvitation(invitation.id), 409, "INVITATION_CANCELLED");
  await expectError(bffGetTrip(id), 404, "TRIP_NOT_FOUND");
});

test("retry keys replay start, activity and finalize through the BFF", async () => {
  // Its own captain and address keep these extra writes within the per-user and login limits.
  bff.defaults.headers.common["X-Real-IP"] = "192.0.2.251";
  const captain = await login("crew");
  const id = await tripId("Retry keys");
  // A retry with the same key after a lost response succeeds instead of returning 409.
  const startKey = randomUUID();
  await bffStartTrip(id, startKey);
  await bffStartTrip(id, startKey);
  await expectError(bffStartTrip(id, randomUUID()), 409, "INVALID_STATUS_TRANSITION");

  const { sections } = await bffGetTimeline(id);
  const draft: CreateActivityPayload = { title: "Ferry", system_type: "TRANSPORTATION", time_mode: "FLEXIBLE" };
  const activityKey = randomUUID();
  const { activity } = await bffCreateTimelineActivity(id, sections[0].id, draft, activityKey);
  expect((await bffCreateTimelineActivity(id, sections[0].id, draft, activityKey)).activity.id).toBe(activity.id);
  await expectError(
    bffCreateTimelineActivity(id, sections[0].id, { ...draft, title: "Other ferry" }, activityKey),
    409, "REQUEST_ALREADY_PROCESSED",
  );

  const expense = await createExpense(id, { title: "Tickets", total_amount: "4.00", participant_ids: [captain] });
  await setExpenseContribution(id, expense.id, captain, { amount: "4.00" });
  const finalizeKey = randomUUID();
  const settlement = await finalizeSettlement(id, finalizeKey);
  expect(await finalizeSettlement(id, finalizeKey)).toEqual(settlement);
  await expectError(finalizeSettlement(id), 409, "SETTLEMENT_ALREADY_FINALIZED");
});

test("chat history and mutation sync agree on the server's change sequence", async () => {
  const captain = await login("other");
  const id = await tripId("Chat history");
  const send = (content: string) => bffSendChatMessage(id, { content, client_message_id: randomUUID() });
  const first = await send("Meet at the station");
  const second = await send("Platform 2");
  expect(first.status).toBe(201);
  expect(second.message.change_sequence).toBeGreaterThan(first.message.change_sequence);
  const recent = await bffListChatHistory(id, { limit: 1 });
  expect(recent.results).toEqual([second.message]);
  if (!recent.next_cursor) throw new Error("Missing chat history cursor");
  const older = await bffListChatHistory(id, { limit: 1, cursor: recent.next_cursor });
  expect(older).toEqual({ results: [first.message], next_cursor: null });

  const reaction = await bffAddReaction(id, first.message.id, "👍");
  expect(reaction.change_sequence).toBeGreaterThan(second.message.change_sequence);
  const changes = await bffSyncChangedChatMessages(id, { changed_since: second.message.change_sequence });
  expect(changes.has_more).toBe(false);
  expect(changes.results).toMatchObject([{
    id: first.message.id, trip_id: id, content: "Meet at the station", ai_status: null,
    change_sequence: reaction.change_sequence,
    reactions: [{ emoji: "👍", count: 1, reacted_by_ids: [captain] }],
  }]);
});

// Two valid 2 x 2 PNGs, so the upload runs Django's real image pipeline.
const PHOTO_PNGS = [
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGM4IScHRAwQCgAfJgQRoo8irwAAAABJRU5ErkJggg==",
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGOQkzsBRAwQCgAZ1gQRShBSHAAAAABJRU5ErkJggg==",
];

// A cursor is an opaque token. A URL would expose Django's host to the browser.
function expectBareCursor(cursor: string | null) {
  if (!cursor) throw new Error("Missing cursor");
  expect(cursor).not.toMatch(/^https?:|:\/\//);
}

test("photo and memory lists give the browser bare cursors and stay hidden from non-members", async () => {
  bff.defaults.headers.common["X-Real-IP"] = "192.0.2.252";
  const owner = await login("guest");
  const id = await tripId("Photo contracts");
  const files = PHOTO_PNGS.map(
    (data, index) => new File([Buffer.from(data, "base64")], `photo-${index}.png`, { type: "image/png" }),
  );
  const uploaded = await bffUploadTripPhotos(id, files, {
    id: randomUUID(), actorId: owner, signal: new AbortController().signal,
  });
  expect(uploaded).toHaveLength(2);

  // Read the raw envelope: the page helper renames the cursor fields.
  const first = await bff.get<TripPhotoListResponse>(`/api/trips/${id}/photos`, { params: { page_size: 1 } });
  expect(Object.keys(first.data).sort()).toEqual(["next", "previous", "results"]);
  expect(first.data.results).toHaveLength(1);
  expect(first.data.previous).toBeNull();
  expectBareCursor(first.data.next);
  const second = await bffListTripPhotos(id, { cursor: first.data.next ?? undefined, pageSize: 1 });
  expect(second.results).toHaveLength(1);
  expect(second.results[0].id).not.toBe(first.data.results[0].id);
  expect([first.data.results[0].id, second.results[0].id].sort()).toEqual(uploaded.map((photo) => photo.id).sort());
  expect(second.nextCursor).toBeNull();
  expectBareCursor(second.previousCursor);

  const memories = await bff.get<TripMemoryListResponse>(`/api/trips/${id}/memories`, { params: { page_size: 1 } });
  expect(Object.keys(memories.data).sort()).toEqual(["next", "previous", "results"]);
  expect(memories.data.results).toHaveLength(1);
  expectBareCursor(memories.data.next);
  const olderMemories = await bffListTripMemories(id, { cursor: memories.data.next ?? undefined, pageSize: 1 });
  expect(olderMemories.results).toHaveLength(1);
  expect(olderMemories.results[0].id).not.toBe(memories.data.results[0].id);
  expectBareCursor(olderMemories.previousCursor);

  await login("outsider");
  await expectError(bffListTripPhotos(id), 404, "TRIP_NOT_FOUND");
  await expectError(bffListTripMemories(id), 404, "TRIP_NOT_FOUND");
});

test("a friend request is sent, listed for the receiver and accepted into both friend lists", async () => {
  bff.defaults.headers.common["X-Real-IP"] = "192.0.2.253";
  await login("host");
  const { friend_request: sent } = await bffSendRequest("crew#API011");
  expect(sent).toMatchObject({
    status: "PENDING",
    sender: { identify_tag: "host#API010" },
    receiver: { identify_tag: "crew#API011" },
  });
  expect((await bffOutgoingRequests()).results.map((request) => request.id)).toEqual([sent.id]);
  expect((await bffFriendList()).results).toEqual([]);

  await login("crew");
  const incoming = await bffIncomingRequests();
  expect(incoming.next).toBeNull();
  expect(incoming.results).toEqual([sent]);
  const { friendship, friend_request_id } = await bffAcceptRequest(sent.id);
  expect(friend_request_id).toBe(sent.id);
  expect(friendship.user).toMatchObject({ identify_tag: "host#API010" });
  expect((await bffIncomingRequests()).results).toEqual([]);
  const crewFriends = await bffFriendList();
  expect(crewFriends).toEqual({ next: null, previous: null, results: [friendship] });

  await login("host");
  const hostFriends = await bffFriendList();
  expect(hostFriends.results).toEqual([
    expect.objectContaining({ friendship_id: friendship.friendship_id, user: expect.objectContaining({ identify_tag: "crew#API011" }) }),
  ]);
  expect((await bffOutgoingRequests()).results).toEqual([]);
  await expectError(bffAcceptRequest(sent.id), 404, "FRIEND_REQUEST_NOT_FOUND");
});

test("a friend request notifies its receiver with a bare-cursor list and an unread count that clears", async () => {
  bff.defaults.headers.common["X-Real-IP"] = "192.0.2.253";
  await login("other");
  await bffSendRequest("member#API001");

  await login("member");
  const list = await bffNotificationsList();
  expect(Object.keys(list).sort()).toEqual(["next_cursor", "previous_cursor", "results"]);
  expect(list.next_cursor).toBeNull();
  expect(list.previous_cursor).toBeNull();
  const [latest] = list.results;
  expect(latest).toMatchObject({
    notification_type: "FRIEND_REQUEST",
    actor: { identify_tag: "other#API002" },
    is_read: false,
    read_at: null,
  });
  expect(await bffUnreadCount()).toEqual({ unread_count: list.results.filter((note) => !note.is_read).length });
  expect((await bffUnreadCount()).unread_count).toBeGreaterThan(0);

  await bffMarkRead(latest.id);
  const after = await bffNotificationsList();
  expect(after.results.find((note) => note.id === latest.id)).toMatchObject({ is_read: true });
  expect((await bffUnreadCount()).unread_count).toBe(list.results.filter((note) => !note.is_read).length - 1);
});
