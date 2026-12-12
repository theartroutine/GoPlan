import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { FriendRequestsContent } from "./friend-requests-content";

const api = vi.hoisted(() => ({
  bffIncomingRequests: vi.fn(),
  bffOutgoingRequests: vi.fn(),
  bffDeclineRequest: vi.fn(),
}));

vi.mock("@/features/friends/infrastructure/friends-api", () => api);

it("recovers one tab and its failed cursor without replaying a decline", async () => {
  const row = { id: "one", sender: { display_name: "Sam" } };
  api.bffOutgoingRequests.mockResolvedValue({ results: [], next: null });
  api.bffIncomingRequests
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({ results: [row], next: "more" })
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({ results: [], next: null });
  api.bffDeclineRequest.mockRejectedValueOnce({ response: { data: { detail: "internal" } } });

  render(<FriendRequestsContent />);
  const click = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
  await screen.findByRole("alert");
  expect(screen.queryByText("No incoming friend requests.")).toBeNull();
  await click("Outgoing");
  expect(screen.getByText("No outgoing friend requests.")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
  await click("Incoming");
  await click("Retry");
  await click("Decline");
  await screen.findByText("Action failed. Please try again.");
  expect(screen.queryByText("internal")).toBeNull();
  await click("Load more");
  await click("Retry");
  expect(screen.getByText("Sam")).toBeVisible();
  expect(api.bffIncomingRequests.mock.calls.map(([cursor]) => cursor)).toEqual([undefined, undefined, "more", "more"]);
  expect(api.bffOutgoingRequests).toHaveBeenCalledOnce();
  expect(api.bffDeclineRequest).toHaveBeenCalledOnce();
});
