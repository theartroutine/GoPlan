import { getHereLocationSearchFetchTimeoutMs } from "@/app/api/location-search/_lib/here-location-guard";

/**
 * Read JSON from HERE. The time limit and the browser's cancellation both cover
 * the body, because a response can stall after its headers arrive.
 * Returns null when HERE answers with an error status.
 */
export async function fetchHereJson<T>(url: URL, clientSignal?: AbortSignal): Promise<T | null> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), getHereLocationSearchFetchTimeoutMs());

  try {
    const response = await fetch(url.toString(), {
      cache: "no-store",
      signal: clientSignal ? AbortSignal.any([clientSignal, timeout.signal]) : timeout.signal,
    });
    return response.ok ? ((await response.json()) as T) : null;
  } finally {
    clearTimeout(timer);
  }
}
