"use client";

import { BellRing } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useAuth } from "@/features/auth/application/auth-context";
import {
  checkPush, disablePush, enablePush, type PushState,
} from "@/features/notifications/application/web-push";
import { Button } from "@/shared/ui/button";

const messages = {
  checking: "Checking this browser…",
  unsupported: "Use a supported browser over HTTPS to receive notifications.",
  install: "On iPhone or iPad, use Share in Safari, add GoPlan to your Home Screen and open it there.",
  blocked: "Notifications are blocked. Allow notifications in the site settings for GoPlan, then check again.",
  unavailable: "Push is unavailable here. You can still check the notification bell.",
  failed: "Couldn’t update notifications. Check your connection and try again.",
  off: "Get invitations and reminders when GoPlan is closed. Alerts hide trip details. Use a personal device.",
  paused: "This browser is subscribed, but GoPlan can’t confirm delivery right now.",
  on: "On in this browser until you log out or go 30 days without opening GoPlan. An alert may arrive after access changes.",
};

export function PushSetting() {
  const account = useAuth().user?.id;
  const [state, setState] = useState<PushState>({ status: "checking" });
  const [revision, setRevision] = useState(0);
  const subscribed = state.status === "on" || state.status === "paused";
  const action = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!account) return;
    let current = true;
    function refresh() {
      if (!action.current) setRevision((n) => n + 1);
    }
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("goplan-push") : null;
    channel?.addEventListener("message", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    void checkPush(account).then(
      (next) => { if (current && !action.current) setState(next); },
      () => { if (current && !action.current) setState({ status: "failed" }); },
    );
    return () => {
      current = false;
      channel?.close();
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [account, revision]);

  useEffect(() => () => { action.current?.abort(); }, [account]);

  async function toggle() {
    if (!account || action.current) return;
    const controller = new AbortController();
    action.current = controller;
    setState({ status: "checking" });
    try {
      if (state.status === "off") await enablePush(account, state, controller.signal);
      if (subscribed) await disablePush();
      if (!controller.signal.aborted) setRevision((n) => n + 1);
    } catch {
      if (!controller.signal.aborted) setState({ status: "failed" });
    } finally {
      action.current = null;
    }
  }

  return (
    <div className="flex items-start gap-3 py-4 text-sm">
      <BellRing aria-hidden className="size-5 shrink-0" />
      <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-[1_1_14rem]">
          <p className="font-medium">Push notifications</p>
          <p aria-live="polite" className="mt-1 text-muted-foreground">{messages[state.status]}</p>
        </div>
        {!(["checking", "unsupported", "install"].includes(state.status)) && (
          <Button
            variant={state.status === "off" ? "default" : "outline"}
            className="ml-auto min-h-11"
            onClick={toggle}
          >
            {subscribed ? "Turn off" : state.status === "off" ? "Turn on" : state.status === "blocked" ? "Check again" : "Try again"}
          </Button>
        )}
      </div>
    </div>
  );
}
