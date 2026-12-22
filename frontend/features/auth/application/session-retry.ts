import axios from "axios";

import type { SessionRetry } from "@/features/auth/domain/types";

/** Covers the one minute refresh throttle when the server gives no deadline. */
const FALLBACK_WAITS_MS = [5_000, 15_000, 40_000];
const MANUAL_WAIT_MS = 5_000;
const MAX_AUTOMATIC_WAIT_MS = 5 * 60_000;
const JITTER_MS = 1_000;

/** The server's `Retry-After` in milliseconds, or null when absent or invalid. */
export function retryAfterMs(error: unknown): number | null {
  if (!axios.isAxiosError(error)) return null;
  const value: unknown = error.response?.headers?.["retry-after"];
  if (typeof value !== "string") return null;
  const text = value.trim();
  // Date.parse accepts loose input such as "-5", so require an HTTP date's GMT suffix.
  const ms = /^\d+$/.test(text)
    ? Number(text) * 1000
    : text.endsWith("GMT") ? Date.parse(text) - Date.now() : NaN;
  return Number.isSafeInteger(ms) ? Math.max(ms, 1_000) : null;
}

/** The server answered that it is busy, or never answered. Neither says the session ended. */
function isTemporary(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false;
  const status = error.response?.status;
  return status === undefined || status === 429 || status >= 500;
}

/** Decide when to check again after `waits` earlier waits. Null means the session is over. */
export function planRetry(error: unknown, waits: number): SessionRetry | null {
  if (!isTemporary(error)) return null;
  const requested = retryAfterMs(error);
  const automatic = waits < FALLBACK_WAITS_MS.length && (requested ?? 0) <= MAX_AUTOMATIC_WAIT_MS;
  const delay = requested ?? FALLBACK_WAITS_MS[waits] ?? MANUAL_WAIT_MS;
  // Spread tabs that were refused together. Jitter only ever adds time.
  return { at: Date.now() + delay + (automatic ? Math.random() * JITTER_MS : 0), automatic };
}
