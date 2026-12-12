import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

import type { BffAuthResponse } from "@/features/auth/domain/types";
import { tokenManager } from "@/features/auth/infrastructure/token-manager";
import { changeChecklist, getChecklist } from "@/features/checklists/infrastructure/checklist-api";
import {
  bffAcceptInvitation, bffCancelTrip, bffListTrips, bffRemoveMember, bffSendInvitations,
} from "@/features/trips/infrastructure/trips-api";
import { bff } from "@/shared/http/bff-client";

async function login(role: "lead" | "member") {
  tokenManager.clear();
  const { data } = await bff.post<BffAuthResponse>("/api/auth/login", {
    email: `tasks-${role}-contract@example.test`, password: "testpass123!",
  });
  tokenManager.set(data.access_token);
  return data.user.id;
}

test.afterEach(() => tokenManager.clear());

test("tasks follow active memberships through removal, rejoin and trip close", async ({ baseURL }) => {
  bff.defaults.baseURL = baseURL;
  bff.defaults.headers.common["X-Real-IP"] = "192.0.2.78";
  await login("lead");
  const id = (await bffListTrips({ q: "Forest camp" })).results[0].id;
  const initial = await getChecklist(id);
  expect(initial).toMatchObject({ can_manage: true, writable: true, tasks: [] });
  const owner = initial.members.find((member) => member.name === "Sam Green");
  if (!owner) throw new Error("Missing checklist member");
  const details = { title: "Bring towels", assignee_id: owner.id };
  const created = await changeChecklist(id, { kind: "create", requestId: randomUUID(), details });
  const [task] = created.tasks;
  expect(task).toEqual({ ...details, id: expect.any(String), version: 1, completed_at: null });
  const member = await login("member");
  expect((await getChecklist(id)).membership_id).toBe(owner.id);
  await expect(changeChecklist(id, { kind: "delete", task })).rejects.toMatchObject({
    response: { status: 403, data: { error_code: "PERMISSION_DENIED" } },
  });
  const [done] = (await changeChecklist(id, { kind: "complete", task, done: true })).tasks;
  expect(done).toMatchObject({ completed_at: expect.any(String), version: 2 });
  await login("lead");
  await bffRemoveMember(id, member);
  const { invitations } = await bffSendInvitations(id, [member]);
  await login("member");
  await expect(getChecklist(id)).rejects.toMatchObject({
    response: { status: 404, data: { error_code: "TRIP_NOT_FOUND" } },
  });
  await bffAcceptInvitation(invitations[0].id);
  const rejoined = await getChecklist(id);
  expect(rejoined.membership_id).not.toBe(owner.id);
  expect(rejoined.tasks).toEqual([{ ...done, assignee_id: null, version: 3 }]);
  await login("lead");
  const removed = await changeChecklist(id, { kind: "delete", task: rejoined.tasks[0] });
  expect(removed.tasks).toEqual([]);
  await bffCancelTrip(id);
  expect(await getChecklist(id)).toMatchObject({ writable: false, can_manage: false });
  await expect(changeChecklist(id, { kind: "create", requestId: randomUUID(), details })).rejects.toMatchObject({
    response: { status: 409, data: { error_code: "TRIP_TERMINAL" } },
  });
});
