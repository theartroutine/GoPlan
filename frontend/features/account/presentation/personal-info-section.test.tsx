import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { PersonalInfoSection } from "./personal-info-section";

vi.mock("@/features/auth/application/auth-context", () => ({
  useAuth: () => ({ user: { first_name: "Mai", last_name: "Trần", email: "mai@example.test" } }),
}));
vi.mock("@/features/account/infrastructure/account-api", () => ({
  bffUpdateProfile: vi.fn().mockRejectedValue(new Error()),
}));

it("does not carry a failed save into the next edit after Cancel", async () => {
  render(<PersonalInfoSection />);
  const first = screen.getByLabelText("First name");
  fireEvent.change(first, { target: { value: "Minh" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not update profile.");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(first).toHaveValue("Mai");
  fireEvent.change(first, { target: { value: "Linh" } });
  expect(screen.queryByRole("alert")).toBeNull();
});
