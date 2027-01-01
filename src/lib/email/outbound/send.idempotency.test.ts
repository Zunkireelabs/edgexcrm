// EDGEX-329: a campaign email goes out once, even when recording that it went out fails.
import { describe, it, expect, vi, beforeEach } from "vitest";

const { providerMock, updates, fail, guardMock } = vi.hoisted(() => ({
  guardMock: vi.fn((to: string, subject: string) => ({ to: [to], subject })),
  providerMock: vi.fn(),
  updates: [] as Record<string, unknown>[],
  fail: { sent: 0 },
}));

const row = { id: "m1", tenant_id: "t", lead_id: "l1", to_email: "a@example.com", subject: "Hi", body_html: "<p>Hi</p>", status: "queued", sending_started_at: null, attempt_count: 0 };
const db = {
  from: () => ({
    select: () => ({ in: () => ({ in: async () => ({ data: [row], error: null }) }) }),
    update: (patch: Record<string, unknown>) => ({
      eq: async () => {
        updates.push(patch);
        return { error: patch.status === "sent" && fail.sent-- > 0 ? { message: "connection lost" } : null };
      },
    }),
  }),
};

vi.mock("@/lib/supabase/scoped", () => ({ scopedClientForTenant: async () => db }));
vi.mock("../sender", () => ({ resolveTenantSender: async () => ({ from: "Co <no-reply@example.com>", orgName: "Co", companyName: "Co" }) }));
vi.mock("../index", async (original) => ({ ...(await original<object>()), getResendClient: () => ({ emails: { send: providerMock } }) }));
vi.mock("./env-guard", () => ({ applyEmailEnvGuard: guardMock }));
vi.mock("./suppression", () => ({ loadSuppressedEmails: async () => new Set(), normalizeEmail: (e: string) => e }));
vi.mock("./unsubscribe", () => ({ getOrCreateUnsubscribeToken: async () => "tok", unsubscribeUrl: () => "https://example.com/u", injectUnsubscribe: (html: string) => html }));
vi.mock("./cap", () => ({ getDailyCapStatus: async () => ({ dailyCap: 100, sentToday: 0, remaining: 100 }) }));
vi.mock("./rate-limit", () => ({ acquireResendRateLimitSlot: async () => {} }));
vi.mock("./transport", () => ({ getEmailTransportMode: () => "resend", sendStubEmail: vi.fn() }));
vi.mock("./reply-capture", () => ({ provisionBulkReplyCapture: async () => new Map(), finalizeBulkReplyCapture: async () => {}, parseFromHeader: () => ({}) }));

import { sendQueuedEmailBatch } from "./send";

const statuses = () => updates.map((u) => u.status);

beforeEach(() => {
  updates.length = 0;
  fail.sent = 0;
  providerMock.mockReset().mockResolvedValue({ data: { id: "p1" }, error: null });
});

describe("campaign sends", () => {
  it("a failed 'sent' write is retried; one email, keyed by the row", async () => {
    fail.sent = 2;
    await sendQueuedEmailBatch("t", ["m1"], { capCaller: "blast" });
    expect(statuses()).toEqual(["sending", "sent", "sent", "sent"]);
    expect(providerMock).toHaveBeenCalledTimes(1);
    expect(providerMock.mock.calls[0][1]).toEqual({ idempotencyKey: "m1" });
  });

  it("a 'sent' write that keeps failing never marks the email failed", async () => {
    fail.sent = 99;
    expect(await sendQueuedEmailBatch("t", ["m1"], { capCaller: "blast" })).toMatchObject({ sent: 1, failed: 0 });
    expect(statuses()).not.toContain("failed");
  });

  it("a key already used counts as sent", async () => {
    providerMock.mockResolvedValue({ data: null, error: { name: "invalid_idempotent_request", message: "used" } });
    await sendQueuedEmailBatch("t", ["m1"], { capCaller: "blast" });
    expect(statuses()).toEqual(["sending", "sent"]);
  });

  it("a sandbox with no test address still aborts the batch", async () => {
    guardMock.mockImplementationOnce(() => {
      throw new Error("no test recipients");
    });
    await expect(sendQueuedEmailBatch("t", ["m1"], { capCaller: "blast" })).rejects.toThrow("no test recipients");
    expect(providerMock).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });

  it("Outreach sends carry no key", async () => {
    await sendQueuedEmailBatch("t", ["m1"]);
    expect(providerMock.mock.calls[0]).toHaveLength(1);
  });
});
