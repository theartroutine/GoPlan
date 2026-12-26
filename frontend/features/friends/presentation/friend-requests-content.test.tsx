import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import type { ComponentProps } from "react";

import FriendsLayout from "@/app/(shell)/friends/layout";
import { NotificationItem } from "@/features/notifications/presentation/notification-item";
import { FriendRequestsContent } from "./friend-requests-content";

vi.mock("next/link", () => ({
  default: ({ onNavigate, onClick, ...props }: ComponentProps<"a"> & { onNavigate?: () => void }) => (
    <a {...props} onClick={(event) => {
      event.preventDefault();
      onClick?.(event);
      onNavigate?.();
    }} />
  ),
}));

const api = vi.hoisted(() => ({
  bffIncomingRequests: vi.fn(),
  bffOutgoingRequests: vi.fn(),
  bffAcceptRequest: vi.fn(),
  bffCancelRequest: vi.fn(),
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

it("updates only request controls while pending and settles on the originating tab", async () => {
  const readName = vi.fn(() => "Sam");
  const first = { id: "one", sender: { get display_name() { return readName(); } } };
  const second = { id: "two", sender: { display_name: "Mai" } };
  const outgoing = { id: "three", receiver: { display_name: "Linh" } };
  api.bffIncomingRequests
    .mockResolvedValueOnce({ results: [first], next: "more" })
    .mockResolvedValueOnce({ results: [second], next: null });
  api.bffOutgoingRequests.mockResolvedValueOnce({ results: [outgoing], next: null });
  const acceptance = Promise.withResolvers<void>();
  api.bffAcceptRequest.mockReturnValueOnce(acceptance.promise);
  api.bffCancelRequest.mockResolvedValueOnce(undefined);

  render(<FriendRequestsContent />);
  await screen.findByText("Sam");
  readName.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  const row = within(await screen.findByRole("group", { name: "Mai" }));
  fireEvent.click(row.getByRole("button", { name: "Accept" }));
  expect(api.bffAcceptRequest).toHaveBeenCalledWith("two");
  expect(row.getByRole("button", { name: "Accepting…" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Accept" })).toBeDisabled();
  expect(readName).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: /Outgoing/ }));
  const cancel = screen.getByRole("button", { name: "Cancel request" });
  expect(cancel).toBeDisabled();
  acceptance.resolve();
  await waitFor(() => expect(cancel).toBeEnabled());
  expect(screen.queryByText("Friend request accepted.")).toBeNull();
  fireEvent.click(cancel);
  expect(api.bffCancelRequest).toHaveBeenCalledWith("three");
  await screen.findByText("No outgoing friend requests.");
  fireEvent.click(screen.getByRole("button", { name: /Incoming/ }));
  expect(screen.getByText("Sam")).toBeVisible();
  expect(screen.queryByText("Mai")).toBeNull();
});

it("reopens Incoming with fresh data when a notification targets the current requests page", async () => {
  api.bffIncomingRequests
    .mockResolvedValueOnce({ results: [], next: null })
    .mockResolvedValueOnce({ results: [{ id: "new", sender: { display_name: "Mai" } }], next: null });
  api.bffOutgoingRequests.mockResolvedValue({ results: [], next: null });
  const markRead = vi.fn();
  render(
    <>
      <NotificationItem
        notification={{
          id: "notice", notification_type: "FRIEND_REQUEST", actor: null, payload: {},
          is_read: false, read_at: null, created_at: "2026-12-14T00:00:00Z",
        }}
        onMarkRead={markRead}
      />
      <FriendsLayout><FriendRequestsContent /></FriendsLayout>
    </>,
  );
  await screen.findByText("No incoming friend requests.");
  fireEvent.click(screen.getByRole("button", { name: "Outgoing" }));
  await screen.findByText("No outgoing friend requests.");
  const previous = location.href;
  try {
    history.replaceState(null, "", "/friends/requests");
    fireEvent.click(screen.getByRole("link", { name: /sent you a friend request/ }));
  } finally {
    history.replaceState(null, "", previous);
  }
  expect(markRead).toHaveBeenCalledWith("notice");
  expect(await screen.findByText("Mai")).toBeVisible();
  expect(screen.getByRole("button", { name: /Incoming/ })).toHaveAttribute("aria-pressed", "true");
});
