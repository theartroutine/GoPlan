"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

import { useAuth } from "@/features/auth/application/auth-context";
import { AuthPage } from "@/features/auth/presentation/auth-page";
import type { SessionRetry } from "@/features/auth/domain/types";
import { Button } from "@/shared/ui/button";

function describe(seconds: number): string {
  if (seconds < 120) return `${seconds} ${seconds === 1 ? "second" : "seconds"}`;
  const minutes = Math.ceil(seconds / 60);
  return minutes < 120 ? `${minutes} minutes` : `${Math.ceil(minutes / 60)} hours`;
}

function Countdown({ retry, onRetry }: { retry: SessionRetry; onRetry: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  const seconds = Math.max(0, Math.ceil((retry.at - now) / 1000));
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  let message = "GoPlan is busy or can’t be reached. We’ll check your sign-in again for you, so you can leave this page open.";
  if (!retry.automatic) message = "GoPlan is still busy or can’t be reached, so we stopped checking your sign-in.";
  else if (!seconds) message = "Checking your sign-in again…";
  return (
    <>
      <p role="status">{message}</p>
      {/* Outside the live region, so a screen reader does not announce every second. */}
      {seconds > 0 && (
        <p className="text-muted-foreground tabular-nums">
          {retry.automatic ? "Next check in" : "You can try again in"} {describe(seconds)}.
        </p>
      )}
      {!retry.automatic && <Button disabled={seconds > 0} onClick={onRetry}>Try again</Button>}
    </>
  );
}

/** Wait and retry status for a session that could not be checked yet. */
export function SessionNotice() {
  const { retry, retrySession } = useAuth();
  if (!retry) return null;
  return (
    <div className="space-y-3 text-sm leading-relaxed [&_button]:min-h-11">
      <Countdown key={retry.at} retry={retry} onRetry={retrySession} />
    </div>
  );
}

/** Stands in for a protected page until the session is confirmed. */
export function SessionWaitPage() {
  const { retry } = useAuth();
  return (
    <AuthPage
      title="We couldn’t check your sign-in yet"
      footer={retry && !retry.automatic && <Link href="/login">Sign in again</Link>}
    >
      <SessionNotice />
    </AuthPage>
  );
}
