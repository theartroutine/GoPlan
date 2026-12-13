"use client";

import { useParams } from "next/navigation";
import type { ReactNode } from "react";

import { AuthGuard } from "@/features/auth/presentation/auth-guard";
import { NotificationsProvider } from "@/features/notifications/application/notifications-context";
import { SidebarProvider } from "@/features/shell/application/sidebar-context";
import { TooltipProvider } from "@/shared/ui/tooltip";

import { Sidebar } from "./sidebar";
import { TopNavbar } from "./top-navbar";

export function AppShell({ children }: { children: ReactNode }) {
  const { tripId } = useParams();
  return (
    <AuthGuard>
      <NotificationsProvider>
        <TooltipProvider delayDuration={0}>
          <SidebarProvider>
            <div className="app-window installed:inset-x-0 flex h-dvh overflow-hidden">
              <a
                href="#main-content"
                className="skip-main sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:not-sr-only focus:rounded-md focus:bg-background focus:px-4 focus:py-2"
              >
                Skip to main content
              </a>
              {tripId ? (
                <div className="trip-shell @container/trip flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
              ) : (
                <>
                  <Sidebar />
                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    <TopNavbar />
                    <main id="main-content" tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto">
                      {children}
                    </main>
                  </div>
                </>
              )}
            </div>
          </SidebarProvider>
        </TooltipProvider>
      </NotificationsProvider>
    </AuthGuard>
  );
}
