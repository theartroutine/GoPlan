import type { NextRequest } from "next/server";

import { proxyInviteLink } from "@/app/api/_lib/invite-link";

export function POST(request: NextRequest) {
  return proxyInviteLink(request, "/api/invitations/link");
}
