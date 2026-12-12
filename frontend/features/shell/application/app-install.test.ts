import { afterEach, expect, it, vi } from "vitest";

import { installState, listenForInstall, requestInstall } from "./app-install";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("consumes a deferred offer once and preserves installation over a late response", async () => {
  const display = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => display);
  const stop = listenForInstall();
  try {
    window.dispatchEvent(new Event("beforeinstallprompt"));
    expect(installState()).toBe("manual");

    const prompt = vi.fn().mockResolvedValue({ outcome: "dismissed" });
    const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), { prompt });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(prompt).not.toHaveBeenCalled();

    const first = requestInstall();
    const second = requestInstall();
    expect(prompt).toHaveBeenCalledOnce();
    display.matches = true;
    display.dispatchEvent(new Event("change"));
    await Promise.all([first, second]);
    expect(installState()).toBe("installed");
  } finally {
    stop();
  }
});
