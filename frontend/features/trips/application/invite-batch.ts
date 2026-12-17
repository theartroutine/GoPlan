import { getApiErrorCode, getApiErrorStatus } from "@/shared/http/api-errors";

/** Matches `SendInvitationsSerializer.invitee_ids` (1 to 20) in Django. */
export const MAX_INVITEES_PER_BATCH = 20;

// Django answers 400 with one of these codes when a recipient is no longer
// invitable. The batch is atomic, so none of its invitations were created.
const RECIPIENT_REJECTIONS = new Set(["INVITE_ERROR", "NOT_FRIEND", "ALREADY_MEMBER", "ALREADY_INVITED"]);

export function isRecipientRejection(error: unknown): boolean {
  const code = getApiErrorCode(error);
  return getApiErrorStatus(error) === 400 && code !== null && RECIPIENT_REJECTIONS.has(code);
}

/** The selected IDs that are still in the latest invitable list, in selection order. */
export function keepInvitable(selected: Iterable<string>, friends: readonly { id: string }[]): string[] {
  const invitable = new Set(friends.map((friend) => friend.id));
  return [...selected].filter((id) => invitable.has(id));
}

/**
 * Tells the captain how a rejected batch changed. It counts the dropped people
 * without naming them or giving a reason, so a deactivated account reads the
 * same as a friend who joined, was invited elsewhere or was unfriended.
 */
export function rejectedBatchNotice(removed: number): string {
  if (removed === 0) return "Could not send these invitations. Review your selection and try again.";
  const people = removed === 1 ? "1 selected friend" : `${removed} selected friends`;
  const verb = removed === 1 ? "was" : "were";
  return `${people} can no longer be invited and ${verb} removed. Review your selection before sending again.`;
}
