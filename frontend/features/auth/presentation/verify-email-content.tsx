"use client";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import axios from "axios";

import { useAuth } from "@/features/auth/application/auth-context";
import { bffResendVerification } from "@/features/auth/infrastructure/auth-api";
import { Button } from "@/shared/ui/button";
import { FormErrorBanner } from "@/shared/ui/form-error-banner";
import { FormSuccessBanner } from "@/shared/ui/form-success-banner";
import { Spinner } from "@/shared/ui/spinner";

export function VerifyEmailContent() {
  const searchParams = useSearchParams();
  const email = searchParams.get("email") ?? "";
  const { status } = useAuth();

  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Fallback: re-bootstrap when user returns to this tab
  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState === "visible" && status === "unauthenticated") {
        window.location.reload();
      }
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [status]);

  const handleResend = useCallback(async () => {
    if (!email) return;
    setError(null);
    setSuccess(false);
    setLoading(true);

    try {
      await bffResendVerification(email);
      setSuccess(true);
    } catch (err) {
      if (axios.isAxiosError(err)) {
        const detail = err.response?.data?.detail;
        setError(typeof detail === "string" ? detail : "Failed to resend verification email.");
      } else {
        setError("Unexpected network error.");
      }
    } finally {
      setLoading(false);
    }
  }, [email]);

  return (
    <div className="space-y-5">
      {error && <FormErrorBanner>{error}</FormErrorBanner>}

      <p className="leading-relaxed">
        Look for an email from GoPlan{email && <> at <strong className="font-semibold">{email}</strong></>}.
        Follow the instructions in the email to continue.
      </p>
      {email && (
        <>
          {success ? (
            <FormSuccessBanner>
              If your account still needs verification, check your inbox for a new link.
            </FormSuccessBanner>
          ) : (
            <p className="text-sm text-muted-foreground">No email yet? Check your spam folder or request another link.</p>
          )}
          <Button variant="outline" className="w-full" onClick={handleResend} disabled={loading}>
            {loading && <Spinner className="size-4" />}
            {success ? "Request another link" : "Resend verification email"}
          </Button>
        </>
      )}
    </div>
  );
}
