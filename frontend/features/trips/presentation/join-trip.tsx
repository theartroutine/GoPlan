"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { useAuth } from "@/features/auth/application/auth-context";
import { LoginForm } from "@/features/auth/presentation/login-form";
import { SessionNotice } from "@/features/auth/presentation/session-wait";
import { SetupProfileForm } from "@/features/auth/presentation/setup-profile-form";
import { acceptInvite, previewInvite, type InvitePreview } from "@/features/trips/infrastructure/invite-link-api";
import { getApiErrorStatus } from "@/shared/http/api-errors";
import { Button } from "@/shared/ui/button";

export function JoinTrip() {
  const { status, user } = useAuth();
  const [invitation, setInvitation] = useState({ credential: "", revision: 0 });
  const { credential, revision } = invitation;

  useEffect(() => {
    // The fragment never goes to the server. Drop it from this history entry on arrival.
    function readInvitation() {
      const value = window.location.hash.slice(1);
      if (value) window.history.replaceState(null, "", "/join");
      setInvitation(current => value || !current.revision
        ? { credential: value, revision: current.revision + 1 }
        : current);
    }
    readInvitation();
    window.addEventListener("hashchange", readInvitation);
    return () => window.removeEventListener("hashchange", readInvitation);
  }, []);

  if (!revision || status === "idle" || status === "loading") {
    return <p role="status">Opening invitation…</p>;
  }
  if (!/^[0-9a-f]{32}:[A-Za-z0-9_-]{43}$/.test(credential)) {
    return <p role="alert">Reopen the original invitation link or scan the QR code again.</p>;
  }
  if (status === "unauthenticated" || status === "waiting") {
    return (
      <>
        <SessionNotice />
        <p className="text-sm">Sign in to review this invitation. You decide whether to join.</p>
        <LoginForm keepTab />
        <p className="text-sm text-muted-foreground">
          New to GoPlan? <a className="font-medium text-primary underline" href="/register" target="_blank" rel="noopener noreferrer">Create an account</a> in a new tab, then return here after verification.
        </p>
      </>
    );
  }
  if (status === "pending_profile") {
    return (
      <>
        <p className="text-sm">Complete your profile to review this invitation.</p>
        <SetupProfileForm stayOnPage />
      </>
    );
  }
  if (!user) return null;
  return <ReviewInvite key={revision + user.id} credential={credential} userId={user.id} email={user.email} />;
}

function ReviewInvite({ credential, userId, email }: { credential: string; userId: string; email: string }) {
  const router = useRouter();
  const [preview, setPreview] = useState<InvitePreview>();
  const [error, setError] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [joining, setJoining] = useState(false);
  const active = useRef(false);

  useEffect(() => {
    active.current = true;
    const controller = new AbortController();
    previewInvite(credential, userId, controller.signal).then(
      data => { if (!controller.signal.aborted) setPreview(data); },
      reason => { if (!controller.signal.aborted) setError(getApiErrorStatus(reason) ?? 0); },
    );
    return () => {
      active.current = false;
      controller.abort();
    };
  }, [credential, userId, attempt]);

  async function join() {
    if (joining) return;
    setJoining(true);
    try {
      const result = await acceptInvite(credential, userId);
      if (active.current) router.replace(`/trips/${result.trip_id}/members`);
    } catch (reason) {
      setPreview(undefined);
      setError(getApiErrorStatus(reason) ?? 0);
      setJoining(false);
    }
  }

  if (error !== null) {
    if (error === 400 || error === 404) {
      return <p role="alert">This invitation is unavailable. It may have expired or been revoked. Ask the captain for a new link.</p>;
    }
    if (error === 401 || error === 403) {
      return <p role="alert">Sign in again and reopen the original invitation.</p>;
    }
    return (
      <>
        <p role="alert">Could not verify your invitation. Check its status before joining.</p>
        <Button onClick={() => { setError(null); setAttempt(attempt + 1); }}>Retry</Button>
      </>
    );
  }
  if (!preview) return <p role="status">Checking invitation…</p>;
  return (
    <>
      <h2 className="text-[2rem] leading-snug font-semibold tracking-tight">{preview.name}</h2>
      {preview.member_trip_id ? (
        <>
          <p>You’re already a member of this trip.</p>
          <Button asChild><a href={`/trips/${preview.member_trip_id}/members`}>Open trip</a></Button>
        </>
      ) : (
        <>
          <p>Join as a member using this account?<strong className="mt-1 block wrap-anywhere">{email}</strong></p>
          <p>Other members will see your profile.</p>
          <p className="text-sm text-muted-foreground">Expires {new Date(preview.expires_at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}</p>
          <div className="flex flex-wrap gap-3 pt-2">
            <Button className="flex-1" disabled={joining} onClick={join}>{joining ? "Joining…" : "Join trip"}</Button>
            <Button variant="outline" disabled={joining} onClick={() => router.replace("/")}>Not now</Button>
          </div>
        </>
      )}
    </>
  );
}
