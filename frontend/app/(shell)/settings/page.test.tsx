import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { SidebarProvider, useSidebar } from "@/features/shell/application/sidebar-context";
import { prefersReducedMotion } from "@/shared/hooks/browser-preferences";

import SettingsPage from "./page";

vi.mock("@/features/auth/application/auth-context", () => ({
  useAuth: () => ({ user: { id: "test" } }),
}));

function SidebarToggle() {
  const { isCollapsed, toggle } = useSidebar();
  return <button aria-expanded={!isCollapsed} onClick={toggle}>Toggle sidebar</button>;
}

function renderSettings() {
  render(
    <SidebarProvider>
      <SidebarToggle />
      <SettingsPage />
    </SidebarProvider>,
  );
  return {
    toggle: screen.getByRole("button", { name: "Toggle sidebar" }),
    sidebar: screen.getByRole("checkbox", { name: "Collapse desktop sidebar" }),
    motion: screen.getByRole("checkbox", { name: "Reduce motion" }),
    reset: screen.getByRole("button", { name: "Reset to defaults" }),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

it("keeps legacy sidebar state, the header and changes from another tab in sync", () => {
  localStorage.setItem("goplan:sidebar", "true");
  const { toggle, sidebar } = renderSettings();
  expect(sidebar).toBeChecked();
  fireEvent.click(toggle);
  expect(sidebar).not.toBeChecked();
  fireEvent.click(sidebar);
  expect(toggle).toHaveAttribute("aria-expanded", "false");

  localStorage.setItem("goplan:sidebar", "invalid");
  act(() => window.dispatchEvent(new StorageEvent("storage", { key: "goplan:sidebar" })));
  expect(sidebar).not.toBeChecked();
  expect(toggle).toHaveAttribute("aria-expanded", "true");
});

it("keeps a failed reset in memory and allows a retry without clearing unrelated storage", () => {
  localStorage.setItem("goplan:sidebar", "true");
  localStorage.setItem("unrelated", "keep");
  const { reset, sidebar, motion } = renderSettings();
  fireEvent.click(motion);
  const blocked = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
    throw new DOMException("Blocked", "SecurityError");
  });
  fireEvent.click(reset);
  expect(screen.getByRole("status")).toHaveTextContent("Storage unavailable");
  expect(sidebar).not.toBeChecked();
  expect(prefersReducedMotion()).toBe(false);
  blocked.mockRestore();
  fireEvent.click(screen.getByRole("button", { name: "Retry saving" }));
  expect(screen.getByRole("status")).toHaveTextContent("Saved");
  expect(localStorage.getItem("goplan:sidebar")).toBeNull();
  expect(localStorage.getItem("unrelated")).toBe("keep");
});

it("honors system motion changes even after reset", () => {
  const query = Object.assign(new EventTarget(), { matches: true });
  const previous = Object.getOwnPropertyDescriptor(window, "matchMedia");
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => query });
  try {
    const { motion, reset } = renderSettings();
    fireEvent.click(motion);
    fireEvent.click(reset);
    expect(motion).not.toBeChecked();
    expect(document.body).toHaveAttribute("data-reduce-motion");
    expect(prefersReducedMotion()).toBe(true);
    query.matches = false;
    act(() => query.dispatchEvent(new Event("change")));
    expect(document.body).not.toHaveAttribute("data-reduce-motion");
  } finally {
    if (previous) Object.defineProperty(window, "matchMedia", previous);
    else Reflect.deleteProperty(window, "matchMedia");
  }
});

it("synchronizes dark mode across tabs and retries blocked changes", () => {
  const { reset } = renderSettings();
  const theme = screen.getByRole("checkbox", { name: "Dark mode" });
  const key = "goplan:dark-mode:v1";
  const blocked = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Blocked", "SecurityError");
  });
  fireEvent.click(theme);
  expect(theme).toBeChecked();
  expect(screen.getByRole("status")).toHaveTextContent("Storage unavailable");
  blocked.mockRestore();
  fireEvent.click(screen.getByRole("button", { name: "Retry saving" }));
  expect(localStorage.getItem(key)).toBe("true");
  localStorage.removeItem(key);
  act(() => window.dispatchEvent(new StorageEvent("storage", { key })));
  expect(theme).not.toBeChecked();
  fireEvent.click(theme);
  fireEvent.click(reset);
  expect(localStorage.getItem(key)).toBeNull();
  expect(theme).not.toBeChecked();
});
