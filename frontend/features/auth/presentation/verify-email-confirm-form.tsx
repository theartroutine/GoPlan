"use client";

import { useCallback, useState, type FormEvent } from "react";
import Link from "next/link";
import axios from "axios";

import { bffVerifyEmail } from "@/features/auth/infrastructure/auth-api";
import { Button } from "@/shared/ui/button";
import { FormErrorBanner } from "@/shared/ui/form-error-banner";
import { FormField } from "@/shared/ui/form-field";
import { Spinner } from "@/shared/ui/spinner";

// The link proves inbox access and the password proves who signed up, so the
// account is confirmed only when one person holds both.
export function VerifyEmailConfirmForm({ token }: { token: string }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [linkInvalid, setLinkInvalid] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleSubmit = useCallback(
    async (e: FormEvent<HTMLFormElement>) => {
      const form = e.currentTarget;
      e.preventDefault();
      setError(null);
      setLoading(true);

      try {
        const data = await bffVerifyEmail(token, password);
        // A full navigation lets the app start from the new session cookie,
        // the same way the emailed link used to land.
        window.location.assign(
          data.user.requires_profile_setup ? "/setup-profile?verified=true" : "/?verified=true",
        );
        return;
      } catch (err) {
        if (axios.isAxiosError(err)) {
          const errData = err.response?.data;
          if (errData?.error_code === "INVALID_OR_EXPIRED_TOKEN") {
            setLinkInvalid(true);
          } else {
            form.querySelector<HTMLInputElement>("#verify-password")?.focus();
            const detail = errData?.detail;
            setError(typeof detail === "string" ? detail : "Could not verify your email. Please try again.");
          }
        } else {
          setError("Unexpected network error.");
        }
      }
      setLoading(false);
    },
    [token, password],
  );

  if (linkInvalid) {
    return (
      <FormErrorBanner>
        This verification link is invalid or expired.{" "}
        <Link href="/login" className="font-medium underline underline-offset-2">
          Sign in to request a new link.
        </Link>
      </FormErrorBanner>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {error && <FormErrorBanner>{error}</FormErrorBanner>}

      <p className="leading-relaxed">Enter the password you chose when you signed up.</p>

      <FormField
        id="verify-password"
        label="Password"
        type="password"
        autoComplete="current-password"
        required
        value={password}
        onChange={(e) => {
          setPassword(e.target.value);
          setError(null);
        }}
      />

      <Button type="submit" disabled={loading} className="w-full">
        {loading && <Spinner className="h-4 w-4" />}
        Verify and sign in
      </Button>
    </form>
  );
}
