import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { acceptInvite, previewInvite } from "@/features/trips/infrastructure/invite-link-api";
import { JoinTrip } from "@/features/trips/presentation/join-trip";

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
vi.mock("@/features/auth/application/auth-context", () => ({
  useAuth: () => ({ status: "authenticated", user: { id: "visitor", email: "visitor@example.test" } }),
}));
vi.mock("@/features/trips/infrastructure/invite-link-api", () => ({
  previewInvite: vi.fn(), acceptInvite: vi.fn(),
}));

it("keeps a newly opened invitation visible when an earlier confirmation finishes", async () => {
  const preview = { expires_at: "2028-01-01T00:00:00Z", member_trip_id: null };
  vi.mocked(previewInvite).mockResolvedValueOnce({ ...preview, name: "First" })
    .mockResolvedValueOnce({ ...preview, name: "Second" });
  let finish!: (value: { trip_id: string }) => void;
  vi.mocked(acceptInvite).mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const url = (letter: string) => "/join#" + letter.repeat(32) + ":" + "x".repeat(43);
  history.replaceState(null, "", url("a"));
  render(<JoinTrip />);
  fireEvent.click(await screen.findByText("Join trip"));
  history.replaceState(null, "", url("b"));
  fireEvent(window, new HashChangeEvent("hashchange"));
  await screen.findByText("Second");
  await act(async () => finish({ trip_id: "first" }));
  expect(replace).not.toHaveBeenCalled();
  expect(screen.getByText("Second")).toBeVisible();
});
