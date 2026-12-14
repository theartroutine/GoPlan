"use client";

import { useCallback, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import axios from "axios";

import { bffPasswordResetConfirm } from "@/features/auth/infrastructure/auth-api";
import type { FieldErrors } from "@/features/auth/domain/types";
import { Button } from "@/shared/ui/button";
import { FormErrorBanner } from "@/shared/ui/form-error-banner";
import { FormField } from "@/shared/ui/form-field";
import { Spinner } from "@/shared/ui/spinner";

interface ResetPasswordFormProps {
  uid: string | null;
  token: string | null;
}

export function ResetPasswordForm({ uid, token }: ResetPasswordFormProps) {
  const router = useRouter();

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [isExpiredToken, setIsExpiredToken] = useState(false);
  const [loading, setLoading] = useState(false);

  const clearFieldError = useCallback((field: keyof FieldErrors) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  }, []);

  const handleSubmit = useCallback(
    async (e: FormEvent<HTMLFormElement>) => {
      const form = e.currentTarget;
      e.preventDefault();
      if (!uid || !token) return;

      setFieldErrors({});
      setError(null);

      if (password !== confirmPassword) {
        form.querySelector<HTMLInputElement>("#reset-confirm-password")?.focus();
        setFieldErrors({ confirm_password: ["Passwords do not match."] });
        return;
      }

      setLoading(true);

      try {
        await bffPasswordResetConfirm(uid, token, password);
        router.push("/login?reset=true");
      } catch (err) {
        if (axios.isAxiosError(err) && err.response?.data) {
          const errData = err.response.data;

          if (errData.error_code === "INVALID_OR_EXPIRED_TOKEN") {
            setIsExpiredToken(true);
            return;
          }

          if (Array.isArray(errData.password)) {
            form.querySelector<HTMLInputElement>("#reset-password")?.focus();
            setFieldErrors({ password: errData.password });
          } else if (typeof errData.detail === "string") {
            setError(errData.detail);
          } else {
            setError("Failed to reset password. Please try again.");
          }
        } else {
          setError("Unexpected network error.");
        }
      } finally {
        setLoading(false);
      }
    },
    [uid, token, password, confirmPassword, router],
  );

  if (!uid || !token || isExpiredToken) {
    return (
      <div className="space-y-4">
        <p role="alert" className="text-muted-foreground">
          This link is invalid or has expired. Reset links work only once.
        </p>
        <Button asChild className="w-full">
          <Link href="/forgot-password">Request a new reset link</Link>
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {error && <FormErrorBanner>{error}</FormErrorBanner>}

      <FormField
        id="reset-password"
        label="New password"
        type="password"
        autoComplete="new-password"
        required
        minLength={8}
        hint="Use at least 8 characters."
        value={password}
        onChange={(e) => {
          setPassword(e.target.value);
          clearFieldError("password");
          setError(null);
        }}
        error={fieldErrors.password?.join(" ")}
      />

      <FormField
        id="reset-confirm-password"
        label="Confirm new password"
        type="password"
        autoComplete="new-password"
        required
        minLength={8}
        value={confirmPassword}
        onChange={(e) => {
          setConfirmPassword(e.target.value);
          clearFieldError("confirm_password");
          setError(null);
        }}
        error={fieldErrors.confirm_password?.join(" ")}
      />

      <Button type="submit" disabled={loading} className="w-full">
        {loading && <Spinner className="h-4 w-4" />}
        Reset password
      </Button>
    </form>
  );
}
