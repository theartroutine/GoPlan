"use client";

import { Activity, ChevronRight, KeyRound, Moon, PanelLeft, UserCircle } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";

import { PushSetting } from "@/features/notifications/presentation/push-setting";
import { InstallSetting } from "@/features/shell/presentation/install-setting";
import { collapsedSidebar, darkMode, reduceMotion, useSystemReducedMotion } from "@/shared/hooks/browser-preferences";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { Label } from "@/shared/ui/label";

export default function SettingsPage() {
  const sidebar = collapsedSidebar.useValue();
  const theme = darkMode.useValue();
  const motion = reduceMotion.useValue();
  const systemReducesMotion = useSystemReducedMotion();
  const temporary = sidebar.temporary || motion.temporary || theme.temporary;

  function reset() {
    darkMode.set(false);
    collapsedSidebar.set(false);
    reduceMotion.set(false);
    toast.success("Defaults applied");
  }

  return (
    <div className="global-workspace mx-auto max-w-3xl space-y-8 px-4 py-6 sm:px-8 sm:py-10">
      <section aria-labelledby="browser-heading">
        <h2 id="browser-heading" className="text-[1.375rem] leading-snug font-semibold">Appearance</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          These preferences apply to everyone using this browser.
        </p>
        <div className="mt-3 divide-y">
          <Label htmlFor="dark-mode" className="cursor-pointer gap-3 py-4 leading-5">
            <Moon aria-hidden className="size-5 shrink-0" />
            <span className="flex-1">Dark mode</span>
            <Checkbox
              id="dark-mode"
              className="size-5 border-foreground/60"
              checked={theme.enabled}
              onCheckedChange={(checked) => darkMode.set(checked === true)}
            />
          </Label>
          <Label htmlFor="reduce-motion" className="cursor-pointer gap-3 py-4 leading-5">
            <Activity aria-hidden className="size-5 shrink-0" />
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
            <PanelLeft aria-hidden className="size-5 shrink-0" />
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
          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <p role="status" className="min-w-40 flex-1 text-sm text-muted-foreground">
              {temporary ? "Storage unavailable. Changes may be lost on reload." : "Saved locally."}
            </p>
            {temporary && (
              <Button
                variant="secondary"
                className="min-h-11"
                onClick={() => {
                  darkMode.retry();
                  collapsedSidebar.retry();
                  reduceMotion.retry();
                }}
              >
                Retry saving
              </Button>
            )}
            <Button variant="outline" className="min-h-11" onClick={reset}>
              Reset to defaults
            </Button>
          </div>
        </div>
      </section>

      <section aria-labelledby="device-heading">
        <h2 id="device-heading" className="text-[1.375rem] leading-snug font-semibold">This device</h2>
        <div className="mt-2 divide-y">
          <InstallSetting />
          <PushSetting />
        </div>
      </section>

      <section aria-labelledby="account-heading">
        <h2 id="account-heading" className="text-[1.375rem] leading-snug font-semibold">Account</h2>
        <div className="mt-2 divide-y">
          {[
            { href: "/profile", label: "Edit profile", icon: UserCircle },
            { href: "/profile#security", label: "Change password", icon: KeyRound },
          ].map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              className="flex items-center gap-3 py-4 text-sm font-medium hover:bg-accent"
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
