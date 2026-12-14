import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { bffPasswordResetConfirm } from "@/features/auth/infrastructure/auth-api";
import { ResetPasswordForm } from "./reset-password-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/features/auth/infrastructure/auth-api", () => ({ bffPasswordResetConfirm: vi.fn() }));

it("keeps a mismatched password local and offers a fresh link when the server rejects the token", async () => {
  vi.mocked(bffPasswordResetConfirm).mockRejectedValueOnce({
    isAxiosError: true, response: { data: { error_code: "INVALID_OR_EXPIRED_TOKEN" } },
  });
  render(<ResetPasswordForm uid="example" token="expired" />);
  const password = screen.getByLabelText("New password");
  const confirm = screen.getByLabelText("Confirm new password");
  const submit = screen.getByRole("button", { name: "Reset password" });
  fireEvent.change(password, { target: { value: "example-one" } });
  fireEvent.change(confirm, { target: { value: "example-two" } });
  fireEvent.click(submit);
  expect(confirm).toHaveFocus();
  expect(confirm).toHaveAccessibleDescription("Passwords do not match.");
  expect(bffPasswordResetConfirm).not.toHaveBeenCalled();

  fireEvent.change(confirm, { target: { value: "example-one" } });
  fireEvent.click(submit);
  const request = await screen.findByRole("link", { name: "Request a new reset link" });
  expect(request).toHaveAttribute("href", "/forgot-password");
  expect(screen.queryByLabelText("New password")).toBeNull();
  expect(bffPasswordResetConfirm).toHaveBeenCalledOnce();
});

it("reveals only the selected password without submitting the reset", () => {
  const calls = vi.mocked(bffPasswordResetConfirm).mockClear();
  render(<ResetPasswordForm uid="example" token="example" />);
  const toggle = screen.getByRole("button", { name: "Show new password" });
  const password = screen.getByLabelText("New password");
  fireEvent.change(password, { target: { value: "example-one" } });
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-pressed", "true");
  expect(password).toHaveAttribute("type", "text");
  for (const input of [password, screen.getByLabelText("Confirm new password")]) {
    expect(input).toHaveAttribute("spellcheck", "false");
    expect(input).toHaveAttribute("autocapitalize", "none");
    expect(input).toHaveAttribute("autocorrect", "off");
  }
  expect(screen.getByLabelText("Confirm new password")).toHaveAttribute("type", "password");
  fireEvent.click(toggle);
  expect(password).toHaveAttribute("type", "password");
  expect(password).toHaveValue("example-one");
  expect(calls).not.toHaveBeenCalled();
});
