"use client";

import * as Dialog from "@radix-ui/react-dialog";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronLeft, ChevronRight, House, Menu } from "lucide-react";

import { NotificationBell } from "@/features/notifications/presentation/notification-bell";
import { useSidebar } from "@/features/shell/application/sidebar-context";
import { Button } from "@/shared/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/shared/ui/tooltip";

import { DashboardNavbar } from "./dashboard-navbar";

const PAGE_TITLES: Record<string, string> = {
  "/payments": "My payments",
  "/friends": "Friends",
  "/friends/requests": "Friend Requests",
  "/friends/add": "Add Friend",
  "/profile": "Profile",
  "/settings": "Settings",
};

const SIDEBAR_LABELS = {
  open: "Open sidebar",
  expand: "Expand sidebar",
  collapse: "Collapse sidebar",
} as const;

export function TopNavbar() {
  const pathname = usePathname();
  const { isCollapsed, toggle } = useSidebar();

  const isTripPage =
    pathname.startsWith("/trips/") && pathname.split("/").length > 2;

  const hasTripNav = isTripPage && pathname !== "/trips/create";

  return (
    <header
      className={`sticky top-0 z-10 flex shrink-0 items-center border-b border-border bg-background/80 backdrop-blur-sm lg:px-6 ${
        hasTripNav
          ? "min-h-14 px-1 md:gap-3 md:px-4"
          : "h-14 gap-3 px-4"
      }`}
    >
      <div className={`flex shrink-0 items-center ${hasTripNav ? "flex-col md:flex-row" : ""}`}>
        <Dialog.Trigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0 any-pointer-coarse:size-11 lg:hidden"
            aria-label={SIDEBAR_LABELS.open}
          >
            <Menu className="h-5 w-5" />
          </Button>
        </Dialog.Trigger>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="hidden shrink-0 rounded-lg border border-border/60 bg-background text-foreground transition-[background-color,border-color,color] duration-200 hover:bg-accent hover:text-accent-foreground lg:inline-flex"
              onClick={toggle}
              aria-expanded={!isCollapsed}
              aria-label={isCollapsed ? SIDEBAR_LABELS.expand : SIDEBAR_LABELS.collapse}
            >
              {isCollapsed ? (
                <ChevronRight className="h-4 w-4" />
              ) : (
                <ChevronLeft className="h-4 w-4" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {isCollapsed ? SIDEBAR_LABELS.expand : SIDEBAR_LABELS.collapse}
          </TooltipContent>
        </Tooltip>
        {pathname !== "/" && (
          <Link
            href="/"
            prefetch={false}
            aria-label="Back to dashboard"
            title="Back to dashboard"
            className="hidden size-11 items-center justify-center rounded-md hover:bg-accent installed:inline-flex"
          >
            <House aria-hidden className="size-5" />
          </Link>
        )}
      </div>

      <div className="flex h-full min-w-0 flex-1 items-center">
        {pathname === "/" ? (
          <DashboardNavbar />
        ) : isTripPage ? (
          <div id="trip-nav-portal" className="@container w-full" />
        ) : (
          <h1 className="text-sm font-semibold">
            {PAGE_TITLES[pathname] ?? ""}
          </h1>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <NotificationBell />
      </div>
    </header>
  );
}
