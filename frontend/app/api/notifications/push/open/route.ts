import type { NextRequest } from "next/server";

import { pushRequest } from "../request";

export function POST(request: NextRequest) {
  return pushRequest(request, "POST", "/api/notifications/push/open");
}
