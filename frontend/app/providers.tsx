"use client";

import { useLayoutEffect, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Toaster } from "sonner";

import { AuthProvider } from "@/features/auth/application/auth-context";
import { WebSocketProvider } from "@/features/realtime/application/ws-context";
import { useInstalledWindow } from "@/features/shell/application/use-installed-window";
import { OfflineSession } from "@/features/trips/application/offline-session";
import { darkMode } from "@/shared/hooks/browser-preferences";
import { ErrorBoundary } from "@/shared/ui/error-boundary";

function PublicHomeLink() {
  // Going straight to / while signed out can cache its redirect and strand the next login.
  return (
    <Link
      href="/login"
      prefetch={false}
      rel="noreferrer"
      className="public-home hidden h-11 items-center gap-2 px-4 text-sm font-medium hover:underline installed:flex"
    >
      <ArrowLeft aria-hidden className="size-4" />
      GoPlan home
    </Link>
  );
}

function isPublicSharePath(pathname: string | null): boolean {
  return pathname?.startsWith("/share/memories/") ?? false;
}

export function Providers({ children }: { children: ReactNode }) {
  useInstalledWindow();
  useLayoutEffect(() => {
    function applyTheme() {
      document.documentElement.classList.toggle("dark", darkMode.snapshot().enabled);
    }
    applyTheme();
    return darkMode.subscribe(applyTheme);
  }, []);
  const pathname = usePathname();

  if (isPublicSharePath(pathname)) {
    return (
      <ErrorBoundary>
        <PublicHomeLink />
        {children}
        <Toaster richColors position="top-right" />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <AuthProvider>
        <WebSocketProvider>
          <OfflineSession />
          {pathname === "/join" && <PublicHomeLink />}
          {children}
        </WebSocketProvider>
        <Toaster richColors position="top-right" />
      </AuthProvider>
    </ErrorBoundary>
  );
}
