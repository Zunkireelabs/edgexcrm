import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeTables } from "@/lib/sms/test-fake-db";
import type { NextRequest } from "next/server";
import type { AuthContext } from "@/lib/api/auth";

// Same three-way delete model as the email side (see
// email-blasts/[id]/route.test.ts): hard-delete a never-sent blast,
// soft-hide one with send history, 409 an in-flight one. sms_messages.blast_id
// CASCADEs, so the hard delete needs no explicit message cleanup.

const requireSmsAccessMock = vi.fn();
vi.mock("@/lib/sms/api-guard", () => ({ requireSmsAccess: requireSmsAccessMock }));

const AUTH = { userId: "user-1", tenantId: "tenant-1", role: "owner" } as unknown as AuthContext;
const params = Promise.resolve({ id: "blast-1" });

function fakeReq(): NextRequest {
  return {} as unknown as NextRequest;
}

function fakeDb(opts: { blastStatus?: string; messageCount?: number }) {
  const fake = fakeTables({
    sms_blasts: opts.blastStatus ? [{ id: "blast-1", status: opts.blastStatus, started_at: null, deleted_at: null }] : [],
    sms_messages: Array.from({ length: opts.messageCount ?? 0 }, () => ({ blast_id: "blast-1" })),
  });
  const calls = {
    get blastHardDeleted() {
      return !!opts.blastStatus && fake.tables.sms_blasts.length === 0;
    },
    get blastSoftDeletedAt() {
      return (fake.tables.sms_blasts[0]?.deleted_at as string | null) ?? null;
    },
  };
  return { db: fake.db, calls };
}

describe("DELETE /api/v1/sms/blasts/[id]", () => {
  beforeEach(() => requireSmsAccessMock.mockReset());

  it("hard-deletes a draft with no materialized messages", async () => {
    const fake = fakeDb({ blastStatus: "draft", messageCount: 0 });
    requireSmsAccessMock.mockResolvedValue({ ok: true, auth: AUTH, db: fake.db });
    const { DELETE } = await import("./route");

    const res = await DELETE(fakeReq(), { params });
    expect(res.status).toBe(200);
    expect(fake.calls.blastHardDeleted).toBe(true);
  });

  it("hard-deletes an already-cancelled draft", async () => {
    const fake = fakeDb({ blastStatus: "cancelled", messageCount: 0 });
    requireSmsAccessMock.mockResolvedValue({ ok: true, auth: AUTH, db: fake.db });
    const { DELETE } = await import("./route");

    const res = await DELETE(fakeReq(), { params });
    expect(res.status).toBe(200);
    expect(fake.calls.blastHardDeleted).toBe(true);
  });

  it("soft-hides a blast that has send history", async () => {
    const fake = fakeDb({ blastStatus: "sent", messageCount: 17 });
    requireSmsAccessMock.mockResolvedValue({ ok: true, auth: AUTH, db: fake.db });
    const { DELETE } = await import("./route");

    const res = await DELETE(fakeReq(), { params });
    expect(res.status).toBe(200);
    expect(fake.calls.blastHardDeleted).toBe(false);
    expect(fake.calls.blastSoftDeletedAt).toEqual(expect.any(String));
  });

  it("409s an in-flight blast", async () => {
    const fake = fakeDb({ blastStatus: "sending", messageCount: 5 });
    requireSmsAccessMock.mockResolvedValue({ ok: true, auth: AUTH, db: fake.db });
    const { DELETE } = await import("./route");

    const res = await DELETE(fakeReq(), { params });
    expect(res.status).toBe(409);
    expect(fake.calls.blastHardDeleted).toBe(false);
  });

  it("409s a scheduled blast — it holds credits, so it has to be cancelled first", async () => {
    const fake = fakeDb({ blastStatus: "scheduled", messageCount: 5 });
    requireSmsAccessMock.mockResolvedValue({ ok: true, auth: AUTH, db: fake.db });
    const { DELETE } = await import("./route");

    const res = await DELETE(fakeReq(), { params });
    expect(res.status).toBe(409);
    expect(fake.calls.blastSoftDeletedAt).toBeNull();
  });

  it("404s when the blast does not exist", async () => {
    const fake = fakeDb({ messageCount: 0 });
    requireSmsAccessMock.mockResolvedValue({ ok: true, auth: AUTH, db: fake.db });
    const { DELETE } = await import("./route");

    const res = await DELETE(fakeReq(), { params });
    expect(res.status).toBe(404);
  });
});
