import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
const { checkRateLimit } = vi.hoisted(() => ({ checkRateLimit: vi.fn() }));
vi.mock("@/lib/api/rate-limit", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api/rate-limit")>()), checkRateLimit }));

import { getChatStatus } from "./status";
import { DEFAULT_WEBSITE_CHAT_SETTINGS } from "./settings";

const INBOX = "AbCdEfGhIjKlMnOpQrStUvWx";
const ok = { allowed: true, remaining: 10, limit: 60, resetAt: 0, retryAfterSeconds: 0 };
const OPEN = Date.parse("2026-12-02T06:00:00Z"); // Wed 11:45 Nepal
const CLOSED = Date.parse("2026-12-02T17:00:00Z"); // Wed 22:45 Nepal

function channel(extra: Record<string, unknown> = {}, chatOver: Record<string, unknown> = {}) {
  return { meta: { website_chat: { enabled: true, inboxType: "api", inboxIdentifier: INBOX, hmacTokenEnc: "x", settings: { ...DEFAULT_WEBSITE_CHAT_SETTINGS, websiteHost: "admizzeducation.com" }, ...chatOver }, ...extra } };
}
function fakeDb(row: unknown, error: { message: string } | null = null) {
  const calls: string[] = [];
  const chain = { select: () => chain, eq: (c: string) => (calls.push(c), chain), maybeSingle: async () => ({ data: row, error }) };
  return { db: { from: vi.fn(() => chain) } as never, calls };
}
const call = (db: never, over: Partial<Parameters<typeof getChatStatus>[0]> = {}) =>
  getChatStatus({ db, inboxIdentifier: INBOX, origin: "https://admizzeducation.com", ip: "1.2.3.4", now: OPEN, ...over });

beforeEach(() => {
  checkRateLimit.mockReset().mockResolvedValue(ok);
  process.env.INBOX_CHATWOOT_ENABLED = "true";
});
afterEach(() => vi.unstubAllEnvs());

describe("getChatStatus", () => {
  const withAi = (ai: unknown = { enabled: true, siteId: "admizz-edu" }) => channel({ website_chat_ai: ai });

  it("online inside office hours, with the allowed origin echoed", async () => {
    expect(await call(fakeDb(withAi()).db)).toEqual({ ok: true, origin: "https://admizzeducation.com", online: true });
  });
  it("offline outside office hours and on a closed day", async () => {
    expect(await call(fakeDb(withAi()).db, { now: CLOSED })).toMatchObject({ ok: true, online: false });
    expect(await call(fakeDb(withAi()).db, { now: Date.parse("2026-12-05T06:00:00Z") })).toMatchObject({ ok: true, online: false }); // Saturday
  });
  it("uses the channel's own saved hours", async () => {
    const sat = withAi({ enabled: true, siteId: "x", officeHours: { timezone: "Asia/Kathmandu", days: [6], open: "10:00", close: "18:00" } });
    expect(await call(fakeDb(sat).db, { now: Date.parse("2026-12-05T06:00:00Z") })).toMatchObject({ online: true });
  });
  it("a channel with no AI chat settings is always online (office hours do not apply to it)", async () => {
    expect(await call(fakeDb(channel()).db, { now: CLOSED })).toMatchObject({ ok: true, online: true });
  });
  it("is the same answer as the session endpoint gives for the same moment", async () => {
    const { channelOnline } = await import("../ai-reply/office-hours");
    for (const now of [OPEN, CLOSED]) expect(channelOnline(withAi().meta, now)).toBe((await call(fakeDb(withAi()).db, { now }) as { online: boolean }).online);
  });
  it("creates nothing: it only reads one channel row, by provider, status and public identifier", async () => {
    const { db, calls } = fakeDb(withAi());
    await call(db);
    expect(calls).toEqual(["provider", "status", "meta->website_chat->>inboxIdentifier"]);
  });

  it("unknown, switched-off or wrong-kind inboxes all look the same (404)", async () => {
    for (const row of [null, channel({}, { enabled: false }), channel({}, { inboxType: "web_widget" }), channel({}, { settings: {} })]) {
      expect(await call(fakeDb(row).db)).toMatchObject({ ok: false, status: 404 });
    }
  });
  it("is off when Chatwoot is not enabled on the server", async () => {
    process.env.INBOX_CHATWOOT_ENABLED = "false";
    expect(await call(fakeDb(withAi()).db)).toMatchObject({ ok: false, status: 404 });
  });
  it("rejects a malformed inbox id before looking anything up", async () => {
    const { db } = fakeDb(withAi());
    for (const bad of [undefined, null, "", "short", "has spaces in it!!", 42, "x".repeat(80)]) expect(await call(db, { inboxIdentifier: bad })).toMatchObject({ ok: false, status: 400 });
    expect((db as unknown as { from: ReturnType<typeof vi.fn> }).from).not.toHaveBeenCalled();
  });
  it("refuses a request with no Origin, and one from another website", async () => {
    expect(await call(fakeDb(withAi()).db, { origin: null })).toMatchObject({ ok: false, status: 403 });
    expect(await call(fakeDb(withAi()).db, { origin: "https://evil.example" })).toMatchObject({ ok: false, status: 403 });
  });
  it("is rate limited per address and per inbox (429 with retry-after)", async () => {
    checkRateLimit.mockResolvedValueOnce({ ...ok, allowed: false, retryAfterSeconds: 30 });
    expect(await call(fakeDb(withAi()).db)).toMatchObject({ ok: false, status: 429, retryAfterSeconds: 30 });
    checkRateLimit.mockReset().mockResolvedValueOnce(ok).mockResolvedValueOnce({ ...ok, allowed: false, retryAfterSeconds: 45 });
    expect(await call(fakeDb(withAi()).db)).toMatchObject({ ok: false, status: 429, retryAfterSeconds: 45 });
    expect(checkRateLimit.mock.calls.map((c) => c[0])).toEqual(["chat_status_ip:1.2.3.4", `chat_status_inbox:${INBOX}`]);
  });
  it("a database error is a 503, not a leak", async () => {
    expect(await call(fakeDb(null, { message: "boom" }).db)).toMatchObject({ ok: false, status: 503 });
  });
});
