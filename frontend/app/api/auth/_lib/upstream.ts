import {
  type UpstreamErrorScope,
  genericUpstreamDetail,
  unavailableUpstreamDetail,
} from "@/app/api/_lib/upstream-error";
import { mergeHeadersWithTrustedClient } from "@/app/api/_lib/upstream-headers";
import { API_BASE_URL } from "@/shared/http/config";

const UPSTREAM_TIMEOUT_DETAIL =
  "The server took too long to respond. Your request may still have gone through, so check before trying again.";

/**
 * Django JSON endpoints answer in well under a second; slow work (AI, video
 * rendering) runs in Celery. 30 s is three times the browser's 10 s default,
 * so it only fires when nothing else stopped a stuck request.
 */
export const DEFAULT_UPSTREAM_TIMEOUT_MS = 30_000;
/** Matches the browser's 120 s budget for multipart uploads. */
export const UPLOAD_UPSTREAM_TIMEOUT_MS = 120_000;

type JsonObject = Record<string, unknown>;

export type UpstreamCallResult =
  | {
      kind: "response";
      ok: boolean;
      status: number;
      data: unknown;
      headers?: Headers;
    }
  | {
      kind: "network_error";
      detail: string;
    }
  | {
      kind: "timeout";
      detail: string;
    };

type UpstreamCallOptions = {
  /** Abort the call and report `timeout` after this many milliseconds. */
  timeoutMs?: number;
};

/** Django's `/api/auth/*` endpoints keep the authentication wording. */
function scopeForPath(path: string): UpstreamErrorScope {
  return path.startsWith("/api/auth/") ? "auth" : "generic";
}

/**
 * Parse Django's JSON body. A non-JSON body (a proxy's HTML error page, a
 * plain-text 413) is never reflected: a failure keeps its status with neutral
 * wording, and a 2xx with an unusable body is reported as a 502.
 */
async function readUpstreamResponse(
  response: Response,
  scope: UpstreamErrorScope,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const raw = await response.text();
  if (!raw) {
    return { ok: response.ok, status: response.status, data: null };
  }

  try {
    return {
      ok: response.ok,
      status: response.status,
      data: JSON.parse(raw) as unknown,
    };
  } catch {
    const status = response.ok ? 502 : response.status;
    return {
      ok: false,
      status,
      data: { detail: genericUpstreamDetail(status, scope) },
    };
  }
}

/**
 * Call Django from a route handler. Pass the client's `request.signal` as
 * `init.signal` so a cancelled browser request stops the upstream call too.
 */
export async function callAuthUpstream(
  path: string,
  init: RequestInit,
  sourceHeaders?: Headers | null,
  { timeoutMs = DEFAULT_UPSTREAM_TIMEOUT_MS }: UpstreamCallOptions = {},
): Promise<UpstreamCallResult> {
  const scope = scopeForPath(path);
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), timeoutMs);
  const signal = init.signal
    ? AbortSignal.any([init.signal, timeout.signal])
    : timeout.signal;

  try {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: mergeHeadersWithTrustedClient(init.headers, sourceHeaders),
      signal,
    });
    const { ok, status, data } = await readUpstreamResponse(response, scope);

    return {
      kind: "response",
      ok,
      status,
      data,
      headers: response.headers,
    };
  } catch {
    if (timeout.signal.aborted && !init.signal?.aborted) {
      return { kind: "timeout", detail: UPSTREAM_TIMEOUT_DETAIL };
    }
    return {
      kind: "network_error",
      detail: unavailableUpstreamDetail(scope),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function asObject(value: unknown): JsonObject | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as JsonObject;
}

export function getString(value: unknown, key: string): string | null {
  const objectValue = asObject(value);
  const candidate = objectValue?.[key];
  return typeof candidate === "string" ? candidate : null;
}

export function extractDetail(value: unknown, fallback: string): string {
  const objectValue = asObject(value);
  const detail = objectValue?.detail;

  if (typeof detail === "string" && detail.length > 0) {
    return detail;
  }

  if (Array.isArray(detail) && detail.length > 0) {
    const first = detail[0];
    if (typeof first === "string" && first.length > 0) {
      return first;
    }
  }

  return fallback;
}

export function extractCode(value: unknown): string | null {
  return getString(value, "code");
}

export function getBoolean(value: unknown, key: string): boolean | null {
  const objectValue = asObject(value);
  const candidate = objectValue?.[key];
  return typeof candidate === "boolean" ? candidate : null;
}

export function extractUserPayload(
  user: JsonObject | null,
): Record<string, unknown> | null {
  if (!user) return null;

  const id = getString(user, "id");
  const email = getString(user, "email");
  if (!id || !email) return null;

  const isProfileCompleted = getBoolean(user, "is_profile_completed");
  const requiresProfileSetup = getBoolean(user, "requires_profile_setup");
  if (isProfileCompleted === null || requiresProfileSetup === null) return null;

  return {
    id,
    email,
    first_name: getString(user, "first_name") ?? "",
    last_name: getString(user, "last_name") ?? "",
    display_name: getString(user, "display_name") ?? "",
    identify_name: getString(user, "identify_name"),
    identify_code: getString(user, "identify_code"),
    identify_tag: getString(user, "identify_tag"),
    avatar_url: getString(user, "avatar_url"),
    email_verified: getBoolean(user, "email_verified") ?? false,
    is_profile_completed: isProfileCompleted,
    requires_profile_setup: requiresProfileSetup,
  };
}

export function normalizeErrorPayload(
  value: unknown,
  fallback: string,
): Record<string, unknown> {
  if (typeof value === "string" && value.length > 0) {
    return { detail: value };
  }

  if (Array.isArray(value)) {
    return { detail: value };
  }

  const objectValue = asObject(value);
  if (objectValue) {
    return objectValue;
  }

  return { detail: fallback };
}
