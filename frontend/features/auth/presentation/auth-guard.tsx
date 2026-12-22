"use client";

import { useEffect, type ReactNode } from "react";
import { useRouter } from "next/navigation";

import { useAuth } from "@/features/auth/application/auth-context";
import { SessionWaitPage } from "@/features/auth/presentation/session-wait";
import { FullPageSpinner } from "@/shared/ui/full-page-spinner";

export function AuthGuard({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (status === "unauthenticated") {
      router.replace("/login");
    }
    if (status === "pending_profile") {
      router.replace("/setup-profile");
    }
  }, [status, router]);

  if (status === "idle" || status === "loading") {
    return <FullPageSpinner />;
  }

  if (status === "waiting") {
    return <SessionWaitPage />;
  }

  if (status !== "authenticated") {
    return null;
  }

  return <>{children}</>;
}
