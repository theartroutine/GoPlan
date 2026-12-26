import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { FriendsPageContent } from "./friends-page-content";

const api = vi.hoisted(() => ({ bffFriendList: vi.fn(), bffRemoveFriend: vi.fn() }));
vi.mock("@/features/friends/infrastructure/friends-api", () => api);

it("keeps a failed removal in its confirmation until the user retries", async () => {
  api.bffFriendList.mockResolvedValue({
    results: [{ friendship_id: "one", user: { display_name: "Linh", identify_tag: "linh#ABC123" } }],
    next: null,
  });
  api.bffRemoveFriend.mockRejectedValueOnce(new Error()).mockResolvedValueOnce(undefined);
  render(<FriendsPageContent />);
  fireEvent.click(await screen.findByRole("button", { name: "Remove Linh" }));
  const dialog = within(screen.getByRole("alertdialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Remove" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent("Could not remove this friend");
  expect(api.bffRemoveFriend).toHaveBeenCalledOnce();
  fireEvent.click(dialog.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.queryByText("Linh")).toBeNull();
  expect(api.bffRemoveFriend).toHaveBeenCalledTimes(2);
});

it("leaves existing friends untouched when appending and removing another friend", async () => {
  const readName = vi.fn(() => "Mai");
  const first = { friendship_id: "first", user: { get display_name() { return readName(); } } };
  const second = { friendship_id: "second", user: { display_name: "Linh" } };
  api.bffFriendList
    .mockResolvedValueOnce({ results: [first], next: "more" })
    .mockResolvedValueOnce({ results: [second], next: null });
  const removal = Promise.withResolvers<void>();
  api.bffRemoveFriend.mockReturnValueOnce(removal.promise);

  render(<FriendsPageContent />);
  await screen.findByText("Mai");
  readName.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  fireEvent.click(await screen.findByRole("button", { name: "Remove Linh" }));
  const dialog = within(screen.getByRole("alertdialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Remove" }));
  expect(api.bffRemoveFriend).toHaveBeenLastCalledWith("second");
  expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
  removal.resolve();
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.queryByText("Linh")).toBeNull();
  expect(screen.getByText("Mai")).toBeVisible();
  expect(readName).not.toHaveBeenCalled();
});
