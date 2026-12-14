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
