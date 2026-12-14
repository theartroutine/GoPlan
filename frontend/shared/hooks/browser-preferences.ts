import { useSyncExternalStore } from "react";

const off = { enabled: false, temporary: false };
const on = { enabled: true, temporary: false };
const unavailable = { enabled: false, temporary: true };

function booleanPreference(key: string) {
  const listeners = new Set<() => void>();
  let pending: typeof off | undefined;

  function snapshot() {
    if (pending) return pending;
    try {
      return localStorage.getItem(key) === "true" ? on : off;
    } catch {
      return unavailable;
    }
  }

  function notify() {
    listeners.forEach((listener) => listener());
  }

  function sync(event: StorageEvent) {
    if (event.key === key || event.key === null) {
      pending = undefined;
      notify();
    }
  }

  function subscribe(listener: () => void) {
    if (!listeners.size) window.addEventListener("storage", sync);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) window.removeEventListener("storage", sync);
    };
  }

  function set(enabled: boolean) {
    try {
      if (enabled) localStorage.setItem(key, "true");
      else localStorage.removeItem(key);
      pending = undefined;
    } catch {
      // Keep the choice in this tab even when reads still return an older value.
      pending = { enabled, temporary: true };
    }
    notify();
  }

  function useValue() {
    return useSyncExternalStore(subscribe, snapshot, () => off);
  }

  function retry() {
    if (pending) set(pending.enabled);
    else notify();
  }

  return { useValue, set, snapshot, retry, subscribe };
}

export const darkMode = booleanPreference("goplan:dark-mode:v1");
export const collapsedSidebar = booleanPreference("goplan:sidebar");
export const reduceMotion = booleanPreference("goplan:reduce-motion:v1");

const motionQuery = "(prefers-reduced-motion: reduce)";

function subscribeToMotion(listener: () => void) {
  const query = window.matchMedia?.(motionQuery);
  query?.addEventListener("change", listener);
  return () => query?.removeEventListener("change", listener);
}

function systemReducesMotion() {
  return window.matchMedia?.(motionQuery).matches ?? false;
}

export function useSystemReducedMotion() {
  return useSyncExternalStore(subscribeToMotion, systemReducesMotion, () => false);
}

export function useReducedMotion() {
  const system = useSystemReducedMotion();
  return reduceMotion.useValue().enabled || system;
}

export function prefersReducedMotion() {
  return reduceMotion.snapshot().enabled || systemReducesMotion();
}
