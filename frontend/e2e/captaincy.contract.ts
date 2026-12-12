import { expect, test } from "@playwright/test";
import axios from "axios";
import type { BffAuthResponse } from "@/features/auth/domain/types";
import { tokenManager } from "@/features/auth/infrastructure/token-manager";
import { transferCaptaincy } from "@/features/trips/infrastructure/captaincy-api";
import { bffGetTrip, bffListTrips, bffUpdateTrip } from "@/features/trips/infrastructure/trips-api";
import { bff } from "@/shared/http/bff-client";

async function login(role: string) {
  tokenManager.clear();
  const { data } = await bff.post<BffAuthResponse>("/api/auth/login", {
    email: `handoff-${role}-contracts@example.test`, password: "testpass123!",
  });
  tokenManager.set(data.access_token);
}

async function expectDenial(request: Promise<unknown>, status: number, code: string) {
  try {
    await request;
  } catch (err) {
    if (!axios.isAxiosError<{ error_code: string }>(err)) throw err;
    expect(err.response?.status).toBe(status);
    expect(err.response?.data.error_code).toBe(code);
    expect(err.response?.headers["cache-control"]).toContain("no-store");
    return;
  }
  throw new Error("Unexpected handoff");
}

test.afterEach(() => tokenManager.clear());

test("captaincy is bound to the reviewed memberships and trip revision through the BFF", async ({ baseURL }) => {
  bff.defaults.baseURL = baseURL;
  bff.defaults.headers.common["X-Real-IP"] = "192.0.2.74";
  await login("lead");
  const [{ id }] = (await bffListTrips({ q: "Coast weekend" })).results;
  const { trip, members } = await bffGetTrip(id);
  const [captain, next] = members;
  expect(next.user.display_name).toBe("Casey Park");
  expect(next.can_receive_captaincy).toBe(true);
  const payload = {
    captain_membership_id: captain.membership_id,
    target_membership_id: next.membership_id,
    trip_updated_at: trip.updated_at,
  };
  await expectDenial(
    transferCaptaincy(id, { ...payload, target_membership_id: captain.membership_id }), 409, "CAPTAINCY_CHANGED",
  );
  expect(await transferCaptaincy(id, payload)).toEqual({ captain_membership_id: next.membership_id });
  await expectDenial(transferCaptaincy(id, payload), 403, "NOT_CAPTAIN");
  const demoted = await bffGetTrip(id);
  expect(demoted.my_membership.role).toBe("MEMBER");
  expect(demoted.members.some((member) => member.can_receive_captaincy)).toBe(false);
  await login("next");
  expect((await bffGetTrip(id)).my_membership.role).toBe("CAPTAIN");
  expect((await bffUpdateTrip(id, { name: "Coast week" })).trip.name).toBe("Coast week");
});
