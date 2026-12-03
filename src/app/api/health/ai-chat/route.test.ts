import { describe, it, expect, vi, beforeEach } from "vitest";

const check = vi.fn();
vi.mock("@/lib/inbox/ai-reply/health", () => ({ aiChatHealth: { check: () => check() } }));

import { GET } from "./route";

beforeEach(() => check.mockReset());

describe("GET /api/health/ai-chat", () => {
  it("200 with {ok, ms} when the AI answered", async () => {
    check.mockResolvedValue({ ok: true, ms: 840 });
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ms: 840 });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
  it("503 with a reason code when it did not", async () => {
    check.mockResolvedValue({ ok: false, ms: 5000, reason: "timeout" });
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, ms: 5000, reason: "timeout" });
  });
});
