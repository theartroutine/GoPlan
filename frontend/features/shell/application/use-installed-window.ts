import { useLayoutEffect } from "react";

export function useInstalledWindow() {
  useLayoutEffect(() => {
    const display = window.matchMedia?.("(display-mode: standalone), (display-mode: fullscreen)");
    const root = document.documentElement;
    const viewport = window.visualViewport;

    function measure() {
      // A keyboard can shrink and pan just the visual viewport. Let pinch zoom
      // magnify the existing layout instead of reflowing it around the user.
      if (viewport && viewport.scale === 1 && root.hasAttribute("data-installed")) {
        root.style.setProperty("--window-height", `${viewport.height}px`);
        root.style.setProperty("--window-top", `${viewport.offsetTop}px`);
      } else {
        root.style.removeProperty("--window-height");
        root.style.removeProperty("--window-top");
      }
    }

    function sync(installed: boolean) {
      root.toggleAttribute("data-installed", installed);
      if (installed) {
        viewport?.addEventListener("resize", measure);
        viewport?.addEventListener("scroll", measure);
      } else {
        viewport?.removeEventListener("resize", measure);
        viewport?.removeEventListener("scroll", measure);
      }
      measure();
    }

    function update() {
      sync(!!display?.matches || ("standalone" in navigator && navigator.standalone === true));
    }
    update();
    display?.addEventListener("change", update);
    return () => {
      display?.removeEventListener("change", update);
      sync(false);
    };
  }, []);
}
