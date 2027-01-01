import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  auth: null as Record<string, unknown> | null,
  rpc: vi.fn(),
  upsert: vi.fn(),
  status: "draft" as string,
  saved: 0,
  filters: [] as [string, unknown[]][],
}));

function chain(result: unknown) {
  const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve(result).then(ok) };
  for (const m of ["eq", "not", "in", "order", "range", "select", "limit"]) q[m] = (...args: unknown[]) => (h.filters.push([m, args]), q);
  q.maybeSingle = async () => ({ data: { id: "x", status: h.status } });
  q.single = async () => ({ data: { id: "new-import" }, error: null });
  return q;
}

vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: async () => h.auth,
  requireAdmin: (a: { role: string }) => a.role === "owner" || a.role === "admin",
}));
vi.mock("@/lib/supabase/queries", () => ({ getTeamMembers: async () => [] }));
vi.mock("@/lib/supabase/scoped", () => ({
  scopedClient: async () => ({
    from: () => ({ select: () => chain({ data: [], count: h.saved, error: null }), insert: () => ({ select: () => chain(null) }), upsert: h.upsert, update: () => chain({ data: [{ id: "x" }], error: null }) }),
    raw: () => ({ rpc: h.rpc }),
  }),
}));

import { GET as history, POST as create } from "@/app/(main)/api/v1/lead-imports/route";
import { POST as addRows, GET as listRows } from "@/app/(main)/api/v1/lead-imports/[id]/rows/route";
import { POST as check } from "@/app/(main)/api/v1/lead-imports/[id]/check/route";

const ID = "11111111-1111-1111-1111-111111111111";
const params = { params: Promise.resolve({ id: ID }) };
const req = (body?: unknown) => {
  const r = new Request("http://test.local/x", body ? { method: "POST", body: JSON.stringify(body) } : {});
  return Object.assign(r, { nextUrl: new URL(r.url) }) as never;
};
const admin = { role: "admin", industryId: "education_consultancy", tenantId: "tenant-1", userId: "user-1" };
const calls = () => [
  create(req({ kind: "lead", file_name: "a.csv" })),
  addRows(req({ rows: [{ row_number: 2, values: {} }] }), params),
  listRows(req(), params),
  check(req(), params),
  history(Object.assign(new Request("http://test.local/x"), { nextUrl: new URL("http://test.local/x?kind=lead") }) as never),
];

beforeEach(() => {
  h.auth = admin;
  h.status = "draft";
  h.saved = 0;
  h.filters = [];
  h.upsert.mockReset().mockResolvedValue({ error: null });
  h.rpc.mockReset().mockResolvedValue({ data: { new_count: 1 }, error: null });
});

describe("who can use the import routes", () => {
  it.each([
    ["signed out", null, 401],
    ["a counselor", { ...admin, role: "counselor" }, 403],
    ["a viewer", { ...admin, role: "viewer" }, 403],
    ["another industry", { ...admin, industryId: "it_agency" }, 403],
  ])("refuses %s on every route", async (_who, auth, status) => {
    h.auth = auth;
    const responses = await Promise.all(calls());
    expect(responses.map((r) => r.status)).toEqual([status, status, status, status, status]);
    expect(h.rpc).not.toHaveBeenCalled();
    expect(h.upsert).not.toHaveBeenCalled();
  });

  it("lets an admin in", async () => {
    expect((await Promise.all(calls())).map((r) => r.status)).toEqual([201, 200, 200, 200, 200]);
    expect(h.rpc).toHaveBeenCalledWith("check_lead_import", { p_tenant: "tenant-1", p_import: ID });
  });
});

describe("last imports", () => {
  it("lists only started imports of the asked kind, newest 5", async () => {
    const res = await calls()[4];
    expect(res.status).toBe(200);
    expect(h.filters).toContainEqual(["eq", ["kind", "lead"]]);
    expect(h.filters).toContainEqual(["in", ["status", ["queued", "running", "completed", "failed", "undoing", "undone"]]]);
    expect(h.filters).toContainEqual(["limit", [5]]);
  });

  it("asks for a kind", async () => {
    expect((await history(req())).status).toBe(422);
  });
});

describe("saving rows", () => {
  it("checks each row on the server and marks the mistakes", async () => {
    await addRows(req({ rows: [{ row_number: 2, values: { first_name: "Asha", phone: "9800000001" } }, { row_number: 3, values: {} }] }), params);
    const [saved, options] = h.upsert.mock.calls[0];
    expect(saved.map((r: { check_result: string | null }) => r.check_result)).toEqual([null, "bad"]);
    expect(options).toEqual({ onConflict: "tenant_id,import_id,row_number" });
  });

  it("refuses rows after the check, and past the row limit", async () => {
    const body = { rows: [{ row_number: 2, values: {} }] };
    h.status = "ready";
    expect((await addRows(req(body), params)).status).toBe(409);
    h.status = "draft";
    h.saved = 15_000;
    expect((await addRows(req(body), params)).status).toBe(422);
    expect(h.upsert).not.toHaveBeenCalled();
  });
});
