// GET /api/public/chat/status?inbox=<public inbox identifier>  ->  { data: { online: boolean } }
// The branded chat widget calls this once when the bubble opens, so "away" shows before the visitor has sent anything.
// It never creates a Chatwoot contact. Cacheable for 60 seconds (Vary: Origin, because the allowed origin is echoed).
// CORS: like the session endpoint, the preflight answers "*" (it carries nothing); the real response names the one allowed origin.

import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { getClientIp } from "@/lib/api/auth";
import { apiError, apiRateLimited, apiSuccess } from "@/lib/api/response";
import { getChatStatus } from "@/lib/inbox/website-chat/status";

const PREFLIGHT_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "600",
};

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: PREFLIGHT_HEADERS });
}

export async function GET(request: NextRequest) {
  // Public route: no session to scope by, so the service client is used for the one row looked up by its public identifier.
  const result = await getChatStatus({
    db: await createServiceClient(),
    inboxIdentifier: request.nextUrl.searchParams.get("inbox"),
    origin: request.headers.get("origin"),
    ip: getClientIp(request),
  });

  if (!result.ok) {
    const response = result.status === 429 ? apiRateLimited(result.retryAfterSeconds ?? 60) : apiError(result.code, result.message, result.status);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }

  const response = apiSuccess({ online: result.online });
  response.headers.set("Access-Control-Allow-Origin", result.origin);
  response.headers.set("Vary", "Origin");
  response.headers.set("Cache-Control", "public, max-age=60");
  return response;
}
