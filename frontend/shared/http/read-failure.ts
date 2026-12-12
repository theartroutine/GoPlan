import { getApiErrorData, getApiErrorStatus } from "@/shared/http/api-errors";

export type ReadFailure = "unavailable" | "throttled" | "temporary";

export function readFailure(error: unknown): ReadFailure {
  switch (getApiErrorStatus(error)) {
    case 401: {
      const data = getApiErrorData(error);
      return data && typeof data === "object" && "code" in data && data.code === "refresh_auth_soft_failed"
        ? "temporary"
        : "unavailable";
    }
    case 403:
    case 404:
      return "unavailable";
    case 429:
      return "throttled";
    default:
      return "temporary";
  }
}
