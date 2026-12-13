"use client";

import { Activity, ChevronRight, KeyRound, PanelLeft, UserCircle } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";

import { PushSetting } from "@/features/notifications/presentation/push-setting";
import { InstallSetting } from "@/features/shell/presentation/install-setting";
import { collapsedSidebar, reduceMotion, useSystemReducedMotion } from "@/shared/hooks/browser-preferences";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { Label } from "@/shared/ui/label";

export default function SettingsPage() {
  const sidebar = collapsedSidebar.useValue();
  const motion = reduceMotion.useValue();
  const systemReducesMotion = useSystemReducedMotion();
  const temporary = sidebar.temporary || motion.temporary;

  function reset() {
    collapsedSidebar.set(false);
    reduceMotion.set(false);
    toast.success("Defaults applied");
  }

  return (
    <div className="mx-auto w-full max-w-[720px] space-y-6 p-4 md:p-6">
      <section aria-labelledby="browser-heading">
        <h2 id="browser-heading" className="text-xl font-semibold">This browser</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Changes apply immediately to everyone using GoPlan in this browser.
        </p>
        <div className="mt-4 divide-y rounded-xl border bg-card px-4 sm:px-5">
          <Label htmlFor="reduce-motion" className="cursor-pointer gap-3 py-4 leading-5">
            <Activity className="size-5 shrink-0" />
            <span className="flex-1">
              <span id="motion-label">Reduce motion</span>
              <span id="motion-description" className="mt-1 block font-normal text-muted-foreground">
                Limit transitions, cover animations and smooth scrolling.
                {systemReducesMotion ? " Your system already reduces motion." : " Leave unchecked to follow your system."}
              </span>
            </span>
            <Checkbox
              id="reduce-motion"
              className="size-5 border-foreground/60"
              aria-labelledby="motion-label"
              aria-describedby="motion-description"
              checked={motion.enabled}
              onCheckedChange={(checked) => reduceMotion.set(checked === true)}
            />
          </Label>
          <Label htmlFor="collapse-sidebar" className="cursor-pointer gap-3 py-4 leading-5">
            <PanelLeft className="size-5 shrink-0" />
            <span className="flex-1">
              <span id="sidebar-label">Collapse desktop sidebar</span>
              <span id="sidebar-description" className="mt-1 block font-normal text-muted-foreground">
                Show icons only on wide screens. The mobile menu always shows labels.
              </span>
            </span>
            <Checkbox
              id="collapse-sidebar"
              className="size-5 border-foreground/60"
              aria-labelledby="sidebar-label"
              aria-describedby="sidebar-description"
              checked={sidebar.enabled}
              onCheckedChange={(checked) => collapsedSidebar.set(checked === true)}
            />
          </Label>
          <InstallSetting />
          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <p role="status" className="min-w-40 flex-1 text-sm text-muted-foreground">
              {temporary ? "Storage unavailable. Changes may be lost on reload." : "Saved in this browser only."}
            </p>
            {temporary && (
              <Button
                variant="secondary"
                className="any-pointer-coarse:min-h-11"
                onClick={() => {
                  collapsedSidebar.retry();
                  reduceMotion.retry();
                }}
              >
                Retry saving
              </Button>
            )}
            <Button variant="outline" className="any-pointer-coarse:min-h-11" onClick={reset}>
              Reset to defaults
            </Button>
          </div>
        </div>
      </section>

      <section aria-labelledby="account-heading">
        <h2 id="account-heading" className="text-xl font-semibold">Account</h2>
        <div className="mt-3 divide-y rounded-xl border bg-card">
          <PushSetting />
          {[
            { href: "/profile", label: "Edit profile", icon: UserCircle },
            { href: "/profile#security", label: "Change password", icon: KeyRound },
          ].map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              className="flex items-center gap-3 px-4 py-4 text-sm font-medium first:rounded-t-xl last:rounded-b-xl hover:bg-accent sm:px-5"
            >
              <Icon className="size-5" />
              {label}
              <ChevronRight className="ml-auto size-4 text-muted-foreground" />
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
