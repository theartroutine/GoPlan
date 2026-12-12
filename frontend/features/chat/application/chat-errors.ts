import axios from "axios";

const ROOM_ACCESS_LOST_ERROR_CODES = new Set(["TRIP_NOT_FOUND", "FORBIDDEN"]);

export function extractErrorCode(error: unknown, fallback: string): string {
  if (axios.isAxiosError<unknown>(error)) {
    const data = error.response?.data;
    if (
      data &&
      typeof data === "object" &&
      !Array.isArray(data) &&
      "error_code" in data &&
      typeof data.error_code === "string"
    ) {
      return data.error_code;
    }
    const status = error.response?.status;
    if (status === 429) return "THROTTLED";
    if (status === 400) return "BAD_REQUEST";
  }
  return fallback;
}

export function isRoomAccessLostError(errorCode: string): boolean {
  return ROOM_ACCESS_LOST_ERROR_CODES.has(errorCode);
}
