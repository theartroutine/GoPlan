import type { NextRequest } from "next/server";

import { pushRequest } from "./request";

export function GET(request: NextRequest) {
  return pushRequest(request, "GET");
}

export function POST(request: NextRequest) {
  return pushRequest(request, "POST");
}

export function DELETE(request: NextRequest) {
  return pushRequest(request, "DELETE");
}
