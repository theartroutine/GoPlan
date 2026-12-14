"use client";

import {
  BadgeCheck,
  CheckCircle2,
  CircleHelp,
  CircleX,
  TimerOff,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";

import type { AIActionDraft } from "@/features/chat/domain/ai-action-drafts";

type StatusConfig = {
  label: string;
  Icon: LucideIcon;
  className: string;
};

const STATUS_CONFIG: Record<AIActionDraft["status"], StatusConfig> = {
  NEEDS_INFO: {
    label: "Needs info",
    Icon: CircleHelp,
    className: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950 dark:text-amber-200 dark:ring-amber-900",
  },
  READY: {
    label: "Draft ready",
    Icon: CheckCircle2,
    className: "bg-muted text-foreground ring-border",
  },
  CONFIRMED: {
    label: "Confirmed",
    Icon: BadgeCheck,
    className: "bg-muted text-muted-foreground ring-border",
  },
  EXECUTED: {
    label: "Done",
    Icon: CheckCircle2,
    className: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950 dark:text-emerald-200 dark:ring-emerald-900",
  },
  CANCELLED: {
    label: "Cancelled",
    Icon: CircleX,
    className: "bg-muted text-muted-foreground ring-border",
  },
  EXPIRED: {
    label: "Expired",
    Icon: TimerOff,
    className: "bg-muted text-muted-foreground ring-border",
  },
  FAILED: {
    label: "Failed",
    Icon: TriangleAlert,
    className: "bg-red-50 text-red-800 ring-red-200 dark:bg-red-950 dark:text-red-200 dark:ring-red-900",
  },
};

export function StatusPill({ status }: { status: AIActionDraft["status"] }) {
  const { label, Icon, className } = STATUS_CONFIG[status];
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`inline-flex min-h-6 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-medium ring-1 ${className}`}
    >
      <Icon className="size-3.5" aria-hidden />
      <span>{label}</span>
    </span>
  );
}
