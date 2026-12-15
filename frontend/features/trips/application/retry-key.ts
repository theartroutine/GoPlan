import axios from "axios";
import { useState } from "react";

import { newRequestId } from "@/features/trips/domain/expense-request";

/**
 * One `request_id` per user action. Django returns the first result when a retry
 * reuses it, so a write whose response was lost is not repeated.
 */
export type RetryKey = {
  /** The key for this payload. A changed payload starts a new action with a new key. */
  take(signature: string): string;
  /** Call after each attempt. Keeps the key only while the outcome is unknown. */
  settle(error?: unknown): void;
};

// No response, a timeout or a 5xx (including the BFF's 504) may hide a committed
// write, so the next attempt must reuse the key. Any other answer is final.
export function isUnansweredWrite(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return true;
  const status = error.response?.status;
  return status === undefined || status >= 500;
}

export function createRetryKey(): RetryKey {
  let current: { key: string; signature: string } | null = null;
  return {
    take(signature) {
      if (current?.signature !== signature) current = { key: newRequestId(), signature };
      return current.key;
    },
    settle(error) {
      if (error === undefined || !isUnansweredWrite(error)) current = null;
    },
  };
}

export function useRetryKey(): RetryKey {
  const [retryKey] = useState(createRetryKey);
  return retryKey;
}
