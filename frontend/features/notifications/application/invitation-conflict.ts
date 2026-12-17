import { getApiErrorCode, getApiErrorStatus } from "@/shared/http/api-errors";

// Conflicts that mean the invitation was already answered somewhere else, or
// its trip closed. The codes alone cannot tell which, so callers must read the
// current status from the server. INVITATION_CANCELLED is explicit and handled
// by the invitation item itself.
const ANSWERED_ELSEWHERE_CODES = new Set(["INVITATION_ERROR", "ALREADY_MEMBER"]);

export function isAnsweredElsewhereConflict(error: unknown): boolean {
  const code = getApiErrorCode(error);
  return (
    getApiErrorStatus(error) === 409 &&
    code !== null &&
    ANSWERED_ELSEWHERE_CODES.has(code)
  );
}
