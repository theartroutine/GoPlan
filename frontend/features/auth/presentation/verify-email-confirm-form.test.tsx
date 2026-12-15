import type { ComponentProps } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { bffVerifyEmail } from "@/features/auth/infrastructure/auth-api";
import { VerifyEmailConfirmForm } from "./verify-email-confirm-form";

vi.mock("@/features/auth/infrastructure/auth-api", () => ({ bffVerifyEmail: vi.fn() }));
vi.mock("next/link", () => ({ default: (props: ComponentProps<"a">) => <a {...props} /> }));

afterEach(() => {
  vi.unstubAllGlobals();
});

it("asks again after a wrong password and keeps the link usable", async () => {
  vi.mocked(bffVerifyEmail).mockRejectedValueOnce({
    isAxiosError: true,
    response: { data: { error_code: "VERIFICATION_PASSWORD_MISMATCH", detail: "That password does not match this sign-up." } },
  });
  render(<VerifyEmailConfirmForm token="link-token" />);
  const password = screen.getByLabelText("Password");
  fireEvent.change(password, { target: { value: "example-wrong" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify and sign in" }));

  expect(await screen.findByText("That password does not match this sign-up.")).toBeInTheDocument();
  expect(password).toHaveFocus();
  expect(screen.getByRole("button", { name: "Verify and sign in" })).toBeEnabled();
  expect(bffVerifyEmail).toHaveBeenCalledWith("link-token", "example-wrong");
});

it("opens profile setup with the new session once the password matches", async () => {
  const assign = vi.fn();
  vi.stubGlobal("location", { ...window.location, assign });
  vi.mocked(bffVerifyEmail).mockResolvedValueOnce({
    user: { requires_profile_setup: true } as never,
    access_token: "access",
  });
  render(<VerifyEmailConfirmForm token="link-token" />);
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "example-right" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify and sign in" }));

  await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/setup-profile?verified=true"));
});

it("offers a new link when the token is no longer valid", async () => {
  vi.mocked(bffVerifyEmail).mockRejectedValueOnce({
    isAxiosError: true,
    response: { data: { error_code: "INVALID_OR_EXPIRED_TOKEN" } },
  });
  render(<VerifyEmailConfirmForm token="used-token" />);
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "example-right" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify and sign in" }));

  expect(await screen.findByRole("link", { name: "Sign in to request a new link." })).toHaveAttribute("href", "/login");
  expect(screen.queryByLabelText("Password")).toBeNull();
});
