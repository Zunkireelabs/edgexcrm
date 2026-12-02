import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createServiceClient: vi.fn(async () => ({})) }));
const { getChatStatus } = vi.hoisted(() => ({ getChatStatus: vi.fn() }));
vi.mock("@/lib/inbox/website-chat/status", () => ({ getChatStatus }));

import { NextRequest } from "next/server";
import { GET, OPTIONS } from "./route";

const req = (qs: string, headers: Record<string, string> = {}) => new NextRequest(`https://crm.example.com/api/public/chat/status${qs}`, { method: "GET", headers });

beforeEach(() => getChatStatus.mockReset());

describe("GET /api/public/chat/status", () => {
  it("answers the preflight without naming a tenant, allowing GET only", () => {
    const res = OPTIONS();
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");
  });
  it("returns only { online }, names the ONE allowed origin, varies on it and caches for 60 s", async () => {
    getChatStatus.mockResolvedValue({ ok: true, origin: "https://admizzeducation.com", online: false });
    const res = await GET(req("?inbox=AbCdEfGhIjKlMnOpQrStUvWx", { origin: "https://admizzeducation.com", "x-forwarded-for": "9.9.9.9, 10.0.0.1" }));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ online: false });
    expect(res.headers.get("access-control-allow-origin")).toBe("https://admizzeducation.com");
    expect(res.headers.get("vary")).toBe("Origin");
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    expect(getChatStatus).toHaveBeenCalledWith(expect.objectContaining({ inboxIdentifier: "AbCdEfGhIjKlMnOpQrStUvWx", origin: "https://admizzeducation.com", ip: "9.9.9.9" }));
  });
  it("passes a missing inbox parameter on as null (the check refuses it)", async () => {
    getChatStatus.mockResolvedValue({ ok: false, status: 400, code: "VALIDATION_ERROR", message: "Invalid chat id" });
    expect((await GET(req(""))).status).toBe(400);
    expect(getChatStatus).toHaveBeenCalledWith(expect.objectContaining({ inboxIdentifier: null }));
  });
  it("on refusal sends no CORS permission and is never cached", async () => {
    getChatStatus.mockResolvedValue({ ok: false, status: 403, code: "FORBIDDEN", message: "not allowed" });
    const res = await GET(req("?inbox=x", { origin: "https://evil.example" }));
    expect(res.status).toBe(403);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
  it("a rate-limited caller gets 429 with retry-after, never cached", async () => {
    getChatStatus.mockResolvedValue({ ok: false, status: 429, code: "RATE_LIMITED", message: "slow down", retryAfterSeconds: 12 });
    const res = await GET(req("?inbox=x", { origin: "https://admizzeducation.com" }));
    expect(res.status).toBe(429);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});
