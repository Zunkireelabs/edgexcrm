import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  reads: { data: { id: "x", status: "ready" }, error: null } as Record<string, unknown>,
  count: { count: 0, error: null } as Record<string, unknown>,
  locked: [{ id: "x" }] as { id: string }[],
  updates: [] as Record<string, unknown>[],
}));

function chain(result: () => unknown) {
  const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve(result()).then(ok) };
  for (const m of ["eq", "not", "in", "order", "range", "select"]) q[m] = () => q;
  q.maybeSingle = async () => h.reads;
  return q;
}

vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: async () => ({ role: "owner", industryId: "education_consultancy", tenantId: "tenant-1", userId: "user-1" }),
  requireAdmin: () => true,
}));
vi.mock("@/lib/supabase/queries", () => ({ getTeamMembers: async () => [] }));
vi.mock("@/lib/supabase/scoped", () => ({
  scopedClient: async () => ({
    from: () => ({
      select: () => chain(() => h.count),
      update: (values: Record<string, unknown>) => {
        h.updates.push(values);
        return chain(() => ({ data: h.locked, error: null }));
      },
      upsert: async () => ({ error: null }),
    }),
    raw: () => ({ rpc: h.rpc }),
  }),
}));

import { POST as addRows } from "@/app/(main)/api/v1/lead-imports/[id]/rows/route";
import { POST as check } from "@/app/(main)/api/v1/lead-imports/[id]/check/route";

const params = { params: Promise.resolve({ id: "11111111-1111-1111-1111-111111111111" }) };
const req = (body?: unknown) => new Request("http://test.local/x", { method: "POST", body: JSON.stringify(body ?? {}) }) as never;
const oneRow = { rows: [{ row_number: 2, values: {} }] };

beforeEach(() => {
  h.reads = { data: { id: "x", status: "ready" }, error: null };
  h.count = { count: 0, error: null };
  h.locked = [{ id: "x" }];
  h.updates = [];
  h.rpc.mockReset().mockResolvedValue({ data: {}, error: null });
});

describe("checking an import", () => {
  it("runs one check at a time", async () => {
    h.locked = [];
    h.reads = { data: { status: "checking" }, error: null };
    expect((await check(req(), params)).status).toBe(409);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("goes back to draft when the check fails, so it can be retried", async () => {
    h.rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    expect((await check(req(), params)).status).toBe(503);
    expect(h.updates).toEqual([{ status: "checking" }, { status: "draft" }]);
  });

  it("says try again, not 'not found', when the database cannot be read", async () => {
    h.reads = { data: null, error: { message: "down" } };
    expect((await check(req(), params)).status).toBe(503);
    expect((await addRows(req(oneRow), params)).status).toBe(503);
  });

  it("does not treat a failed row count as zero", async () => {
    h.reads = { data: { id: "x", status: "draft" }, error: null };
    h.count = { count: null, error: { message: "down" } };
    expect((await addRows(req(oneRow), params)).status).toBe(503);
  });
});
