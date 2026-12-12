import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

import type { BffAuthResponse } from "@/features/auth/domain/types";
import { tokenManager } from "@/features/auth/infrastructure/token-manager";
import { closePoll, createPoll, listPolls, vote } from "@/features/trips/infrastructure/polls-api";
import { bffListTrips } from "@/features/trips/infrastructure/trips-api";
import { bff } from "@/shared/http/bff-client";

async function login(role: "lead" | "voter" | "outside") {
  tokenManager.clear();
  const { data } = await bff.post<BffAuthResponse>("/api/auth/login", {
    email: `poll-${role}-contract@example.test`, password: "testpass123!",
  });
  tokenManager.set(data.access_token);
}

test.afterEach(() => tokenManager.clear());

test("poll totals are shared but choices and permissions belong to the requesting account", async ({ baseURL }) => {
  bff.defaults.baseURL = baseURL;
  bff.defaults.headers.common["X-Real-IP"] = "192.0.2.81";
  await login("lead");
  const id = (await bffListTrips({ q: "Forest weekend" })).results[0].id;
  const list = () => listPolls(id, new AbortController().signal);
  const draft = { request_id: randomUUID(), question: "Where?", choices: ["Lake", "Hill"] };
  const created = await createPoll(id, draft);
  expect(created.can_manage).toBe(true);
  expect(await createPoll(id, draft)).toEqual(created);
  const poll = created.polls[0];
  const [lake, hill] = poll.choices;
  expect(poll).toEqual({
    id: expect.any(String), question: draft.question, closed: false, my_choice_id: null, total: 0,
    choices: draft.choices.map((label) => ({ id: expect.any(String), label, votes: 0 })),
  });
  await vote(id, poll.id, lake.id);

  await login("voter");
  expect(await vote(id, poll.id, hill.id)).toEqual({
    can_manage: false, can_vote: true,
    polls: [{ ...poll, total: 2, my_choice_id: hill.id, choices: poll.choices.map((row) => ({ ...row, votes: 1 })) }],
  });
  expect((await vote(id, poll.id, lake.id)).polls[0].total).toBe(2);
  await login("lead");
  expect((await closePoll(id, poll.id)).polls).toEqual([
    { ...poll, total: 2, closed: true, my_choice_id: lake.id, choices: [{ ...lake, votes: 2 }, hill] },
  ]);
  // Assert only public error fields, never an Axios request with authentication headers.
  await login("outside");
  const denied = await list().then(() => null, (error) => ({
    status: error.response?.status, code: error.response?.data?.error_code,
  }));
  expect(denied).toEqual({ status: 404, code: "TRIP_NOT_FOUND" });
});
