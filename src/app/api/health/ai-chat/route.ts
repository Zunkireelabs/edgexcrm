import { NextResponse } from "next/server";
import { aiChatHealth } from "@/lib/inbox/ai-reply/health";

// GET /api/health/ai-chat — does the Admizz website chat's AI answer a "hello" in time? 200 {"ok":true,"ms":n} when it does,
// 503 {"ok":false,"ms":n,"reason":"timeout|error|empty_answer|not_configured"} when it does not. Point an external monitor at it.
//
// Public on purpose (a monitor has no session) and low-information: never an answer, never error text. At most one real search call
// per 60 seconds per server process; in between the last result is returned (see lib/inbox/ai-reply/health.ts).

export const dynamic = "force-dynamic";

export async function GET() {
  const result = await aiChatHealth.check();
  return NextResponse.json(result, { status: result.ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
