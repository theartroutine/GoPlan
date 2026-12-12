import type { NextRequest } from "next/server";

import { proxyInviteLink } from "@/app/api/_lib/invite-link";

export async function GET(request: NextRequest, { params }: { params: Promise<{ tripId: string }> }) {
  const { tripId } = await params;
  return proxyInviteLink(request, `/api/trips/${encodeURIComponent(tripId)}/invite-link`);
}

export { GET as POST };
