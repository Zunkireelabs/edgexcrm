// EDGEX-287: quick-reply API — staff read, admins write, tenants never see each other. In-memory DB, no local DB.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";
import type { NextRequest } from "next/server";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const state = vi.hoisted(() => ({ auth: null as Record<string, unknown> | null, db: null as unknown }));

vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: vi.fn(async () => state.auth),
  requireAdmin: (a: { role: string }) => a.role === "owner" || a.role === "admin",
}));
vi.mock("@/lib/api/permissions", () => ({ canSeeNav: (p: { nav: boolean }) => p.nav }));
vi.mock("@/lib/api/audit", () => ({ createAuditLog: vi.fn() }));
// Same shape as the real scopedClient: every query is pinned to the caller's tenant.
vi.mock("@/lib/supabase/scoped", () => ({
  scopedClient: async (auth: { tenantId: string }) => {
    const db = state.db as ReturnType<typeof fakeSupabase>["db"];
    return {
      from: (t: string) => ({
        select: () => db.from(t).select().eq("tenant_id", auth.tenantId),
        update: (v: Record<string, unknown>) => db.from(t).update(v).eq("tenant_id", auth.tenantId),
        delete: () => db.from(t).delete().eq("tenant_id", auth.tenantId),
        insert: (r: Record<string, unknown>) => db.from(t).insert({ ...r, tenant_id: auth.tenantId }),
      }),
    };
  },
}));

import { createAuditLog } from "@/lib/api/audit";
import { GET, POST } from "./route";
import { PATCH, DELETE } from "./[id]/route";

const req = (body: unknown) => ({ json: async () => body }) as unknown as NextRequest;
const as = (role: string, over: Record<string, unknown> = {}) => {
  state.auth = { userId: "u1", tenantId: "t1", role, permissions: { nav: true }, ...over };
};
const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  state.db = fakeSupabase({
    inbox_quick_replies: [
      { id: A, tenant_id: "t1", title: "Office address", body: "We are at Putalisadak." },
      { id: B, tenant_id: "t2", title: "Other tenant", body: "secret" },
    ],
  }).db;
  as("staff");
});

describe("quick replies API", () => {
  it("staff can read, and only their own tenant's replies come back", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const rows = (await res.json()).data as { id: string; title: string }[];
    expect(rows.map((r) => [r.id, r.title])).toEqual([[A, "Office address"]]);
  });
  it("no Inbox access → 403", async () => {
    as("staff", { permissions: { nav: false } });
    expect((await GET()).status).toBe(403);
  });
  it("staff cannot create, edit or delete", async () => {
    expect((await POST(req({ title: "x", body: "y" }))).status).toBe(403);
    expect((await PATCH(req({ title: "x" }), params(A))).status).toBe(403);
    expect((await DELETE(req({}), params(A))).status).toBe(403);
  });
  it("admin creates (trimmed), edits and deletes", async () => {
    as("admin");
    const created = await POST(req({ title: "  Fees  ", body: " See the fee sheet. " }));
    expect(created.status).toBe(201);
    expect((await created.json()).data).toMatchObject({ title: "Fees", body: "See the fee sheet." });
    const edited = await PATCH(req({ body: "New text" }), params(A));
    expect((await edited.json()).data).toMatchObject({ id: A, title: "Office address", body: "New text" });
    expect((await DELETE(req({}), params(A))).status).toBe(200);
  });
  it("the edit's audit log carries the real old value, only for fields that changed; delete logs the title", async () => {
    as("admin");
    await PATCH(req({ title: "Office address", body: "New text" }), params(A));
    expect(createAuditLog).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: "inbox_quick_reply.updated", changes: { body: { old: "We are at Putalisadak.", new: "New text" } } })
    );
    await DELETE(req({}), params(A));
    expect(createAuditLog).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: "inbox_quick_reply.deleted", changes: { title: { old: "Office address", new: null } } })
    );
  });
  it("another tenant's id is a 404 for PATCH and DELETE, and the row survives", async () => {
    as("admin");
    expect((await PATCH(req({ title: "hacked" }), params(B))).status).toBe(404);
    expect((await DELETE(req({}), params(B))).status).toBe(404);
    const other = (state.db as ReturnType<typeof fakeSupabase>["db"]).from("inbox_quick_replies").select().eq("id", B);
    expect(((await other).data as unknown[]).length).toBe(1);
  });
  it("limits: title 60, body 1000, blank after trim, bad JSON, bad id", async () => {
    as("admin");
    expect((await POST(req({ title: "x".repeat(61), body: "ok" }))).status).toBe(422);
    expect((await POST(req({ title: "ok", body: "x".repeat(1001) }))).status).toBe(422);
    expect((await POST(req({ title: "x".repeat(60), body: "x".repeat(1000) }))).status).toBe(201);
    expect((await POST(req({ title: "   ", body: "ok" }))).status).toBe(422);
    expect((await POST({ json: async () => { throw new Error("bad"); } } as unknown as NextRequest)).status).toBe(400);
    expect((await PATCH(req({ title: "a" }), params("not-a-uuid"))).status).toBe(400);
  });
});
