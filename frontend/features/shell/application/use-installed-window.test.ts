import { renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { useInstalledWindow } from "./use-installed-window";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("tracks the visible area in standalone mode without reflowing pinch zoom", () => {
  const media = Object.assign(new EventTarget(), { matches: false });
  const viewport = Object.assign(new EventTarget(), { height: 812, offsetTop: 0, scale: 1 });
  vi.stubGlobal("matchMedia", (query: string) => query.includes("(display-mode: standalone)") ? media : null);
  vi.stubGlobal("visualViewport", viewport);
  const root = document.documentElement;
  const { unmount } = renderHook(useInstalledWindow);
  expect(root).not.toHaveAttribute("data-installed");

  media.matches = true;
  media.dispatchEvent(new Event("change"));
  viewport.height = 315;
  viewport.dispatchEvent(new Event("resize"));
  viewport.offsetTop = 24;
  viewport.dispatchEvent(new Event("scroll"));
  expect(root.style.getPropertyValue("--window-height")).toBe("315px");
  expect(root.style.getPropertyValue("--window-top")).toBe("24px");

  viewport.scale = 2;
  viewport.dispatchEvent(new Event("resize"));
  expect(root.style.getPropertyValue("--window-height")).toBe("");
  expect(root.style.getPropertyValue("--window-top")).toBe("");
  unmount();
  expect(root).not.toHaveAttribute("data-installed");
});
