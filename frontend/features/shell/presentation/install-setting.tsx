import { Download } from "lucide-react";
import { useSyncExternalStore } from "react";

import { installState, requestInstall, subscribeToInstall } from "@/features/shell/application/app-install";
import { Button } from "@/shared/ui/button";

const messages = {
  prompting: "Check your browser for the installation prompt.",
  accepted: "Installation requested.",
  dismissed: "Installation dismissed. You can keep using GoPlan here.",
  failed: "Couldn’t open the prompt. Try installing from your browser menu.",
  installed: "GoPlan is installed.",
};

export function InstallSetting() {
  const state = useSyncExternalStore(subscribeToInstall, installState, () => "manual" as const);

  return (
    <div className="flex items-center gap-3 py-4 text-sm">
      <Download aria-hidden className="size-5 shrink-0" />
      <div className="flex-1">
        <p className="font-medium">GoPlan on this device</p>
        <div aria-live="polite" className="mt-1 text-muted-foreground">
          {typeof state !== "string" ? "Open GoPlan in its own window." : state === "manual" ? (
            <details>
              <summary className="cursor-pointer py-2 font-medium text-foreground any-pointer-coarse:min-h-11">
                How to install
              </summary>
              <p>Look for Install or Add to Home screen in your browser menu, if available.</p>
              <p className="mt-2">
                On iPhone or iPad, open GoPlan in Safari. Choose Share, then Add to Home Screen.
                Turn on Open as Web App if shown and tap Add.
              </p>
            </details>
          ) : messages[state]}
        </div>
      </div>
      {typeof state !== "string" && (
        <Button className="any-pointer-coarse:min-h-11" onClick={requestInstall}>Install GoPlan</Button>
      )}
    </div>
  );
}
