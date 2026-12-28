// EDGEX-310: reassigning leads keeps their status.
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";
import { describeAuditEvent } from "@/components/dashboard/lead/activities/describe-audit-event";

const authenticateRequestMock = vi.fn();
vi.mock("@/lib/api/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api/auth")>()), authenticateRequest: authenticateRequestMock }));
const createServiceClientMock = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: createServiceClientMock }));
const createAuditLogMock = vi.fn<(arg: unknown) => Promise<void>>(async () => {});
vi.mock("@/lib/api/audit", () => ({ createAuditLog: createAuditLogMock, emitEvent: vi.fn(async () => {}) }));
const notifyMock = vi.fn();
vi.mock("@/lib/notifications", () => ({ createNotificationsExcept: notifyMock, NotificationTypes: {} }));
vi.mock("@/lib/email/send-lead-assigned", () => ({ sendBulkAssignedEmail: vi.fn() }));
vi.mock("@/lib/leads/branch-membership", () => ({ syncOriginMembership: vi.fn(async () => {}) }));
vi.mock("@/lib/leads/branch-resolution", () => ({ assignmentBranchTarget: async () => null, branchMoveOnAssignment: () => false }));
vi.mock("@/lib/leads/collaborators", () => ({ addLeadCollaborators: vi.fn(async () => {}) }));
const assignDisplayIdsMock = vi.fn<(arg: unknown) => Promise<void>>(async () => {});
vi.mock("@/lib/leads/assign-display-ids", () => ({ assignDisplayIds: assignDisplayIdsMock }));
const autoEnrollMock = vi.fn<(arg: unknown) => Promise<void>>(async () => {});
vi.mock("@/industries/_shared/features/outreach/lib/stage-auto-enroll", () => ({ onLeadsEnteredStageSafe: autoEnrollMock }));
const readinessMock = vi.fn<(...args: unknown[]) => Promise<{ ready: boolean; missing: string[] }>>(async () => ({ ready: false, missing: ["consent"] }));
vi.mock("@/lib/leads/applications-readiness", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/leads/applications-readiness")>()), checkApplicationsReadiness: readinessMock }));
vi.mock("@/industries/education-consultancy/features/home/server/assignment/outcome-record", () => ({ recordHumanAssignment: vi.fn() }));
vi.mock("@/lib/logger", () => ({ createRequestLogger: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn() }) }));

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [A, B, NEW_ASSIGNEE] = [uuid(1), uuid(2), uuid(9)];
const list = (n: number, slug: string, sort_order: number, over: Record<string, unknown> = {}) => ({
  id: uuid(100 + n), slug, name: slug, sort_order, is_archive: false, is_staging: false, access: { mode: "all" }, pipeline_id: `pipe-${slug}`, ...over,
});
const LISTS = {
  staging: list(0, "new-leads", 0, { is_staging: true }),
  qualified: list(1, "qualified", 10),
  prospects: list(2, "prospects", 20),
  applications: list(3, "applications", 30),
  archive: list(4, "archive", 40, { is_archive: true }),
};
type ListKey = keyof typeof LISTS;
const lead = (id: string, at: ListKey, over: Record<string, unknown> = {}) => ({
  id, assigned_to: "old-owner", branch_id: null, list_id: LISTS[at].id, pipeline_id: LISTS[at].pipeline_id, stage_id: "mid", status: "offer-received", tags: [], ...over,
});

let leadRows: ReturnType<typeof lead>[] = [];
let updates: { payload: Record<string, unknown>; ids: string[] }[] = [];
let sourceReadFails = false;

function from(table: string) {
  const eq: Record<string, unknown> = {};
  let ids: string[] | null = null;
  let payload: Record<string, unknown> | null = null;
  const rows = (): unknown[] => {
    if (table === "leads") return leadRows.filter((l) => !ids || ids.includes(l.id));
    if (table === "lead_lists") return Object.values(LISTS).filter((l) => (!ids || ids.includes(l.id)) && (!eq.id || eq.id === l.id));
    if (table === "pipeline_stages") return [eq.id ? { id: eq.id, slug: "restored" } : { id: "first", slug: "new-applicant" }];
    if (table === "tenant_users") return [{ id: "m", branch_id: null, role: "member", positions: null }];
    return [];
  };
  const done = () => {
    if (payload && table === "leads") updates.push({ payload, ids: ids ?? [String(eq.id)] });
    // The source-Stage read is the lead_lists lookup by ids.
    if (sourceReadFails && table === "lead_lists" && ids) return { data: null, error: { message: "boom" } };
    return { data: rows(), error: null };
  };
  const b: Record<string, unknown> = {
    eq: (c: string, v: unknown) => ((eq[c] = v), b),
    in: (c: string, v: string[]) => (c === "id" && (ids = v), b),
    update: (p: Record<string, unknown>) => ((payload = p), b),
    single: async () => ({ data: rows()[0] ?? null, error: null }),
    maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(done()).then(res, rej),
  };
  for (const m of ["select", "is", "not", "order", "limit", "neq", "insert", "upsert"]) b[m] = () => b;
  return b;
}

const owner = { userId: "admin", tenantId: "t1", role: "owner", industryId: "education_consultancy", branchId: null, branchMemberIds: [], positionSlug: null, permissions: { baseTier: "owner", leadScope: "all" } };
const executive = { ...owner, userId: "exec", role: "member", branchId: "b1", branchMemberIds: ["old-owner"], positionSlug: "lead-executive", permissions: { baseTier: "member", leadScope: "team" } };

async function patch(body: Record<string, unknown>) {
  const { PATCH } = await import("./route");
  const res = await PATCH({ json: async () => ({ ids: leadRows.map((l) => l.id), ...body }), headers: { get: () => null } } as unknown as NextRequest);
  return { status: res.status, body: await res.json() };
}
/** Every column the request wrote on one lead. */
const written = (id: string) => Object.assign({}, ...updates.filter((u) => u.ids.includes(id)).map((u) => u.payload)) as Record<string, unknown>;
const audit = (id: string) => (createAuditLogMock.mock.calls.map((c) => c[0]) as { entityId: string; changes: Record<string, unknown> }[]).find((a) => a.entityId === id)?.changes;
const expectStayed = (id: string) => {
  expect(written(id)).toMatchObject({ assigned_to: NEW_ASSIGNEE });
  const cols = ["list_id", "pipeline_id", "stage_id", "status", "stage_changed_at", "lead_type", "archived_at"];
  expect(Object.fromEntries(cols.filter((c) => c in written(id)).map((c) => [c, written(id)[c]]))).toEqual({});
};
const expectLanded = (id: string, at: ListKey) =>
  expect(written(id)).toMatchObject({ assigned_to: NEW_ASSIGNEE, list_id: LISTS[at].id, pipeline_id: LISTS[at].pipeline_id, stage_id: "first", status: "new-applicant" });

beforeEach(() => {
  vi.clearAllMocks();
  authenticateRequestMock.mockResolvedValue(owner);
  createServiceClientMock.mockResolvedValue({ from, auth: { admin: { getUserById: async () => ({ data: null }) } } });
  updates = [];
  sourceReadFails = false;
});

describe("bulk reassign keeps the status", () => {
  it("1. same stage: only the assignee changes", async () => {
    leadRows = [lead(A, "applications")];
    expect((await patch({ assigned_to: NEW_ASSIGNEE, list_id: LISTS.applications.id })).status).toBe(200);
    expectStayed(A);
  });

  it("2. an automatic move never goes backward", async () => {
    leadRows = [lead(A, "applications")];
    expect((await patch({ assigned_to: NEW_ASSIGNEE, list_id: LISTS.prospects.id, list_auto: true })).status).toBe(200);
    expectStayed(A);
  });
});

describe("bulk moves that still happen", () => {
  it("3. mixed selection: each lead gets its own update and both count", async () => {
    leadRows = [lead(A, "prospects"), lead(B, "qualified")];
    const res = await patch({ assigned_to: NEW_ASSIGNEE, list_id: LISTS.prospects.id, list_auto: true });
    expectStayed(A);
    expectLanded(B, "prospects");
    expect(res.body.data.updated).toBe(2);
  });
  it("4. a staging lead moves and lands on the first status, despite its sort order", async () => {
    leadRows = [lead(A, "staging")];
    await patch({ assigned_to: NEW_ASSIGNEE, list_id: LISTS.prospects.id, list_auto: true });
    expectLanded(A, "prospects");
  });
  it("5. a Stage the user picked can move a lead back", async () => {
    leadRows = [lead(A, "applications")];
    await patch({ assigned_to: NEW_ASSIGNEE, list_id: LISTS.qualified.id });
    expectLanded(A, "qualified");
  });
  it("6. Archive restore keeps the caller's stage", async () => {
    leadRows = [lead(A, "archive")];
    await patch({ list_id: LISTS.archive.id, stage_id: uuid(55), archive_reason: "x" });
    expect(written(A)).toMatchObject({ stage_id: uuid(55), status: "restored" });
    updates = [];
    await patch({ list_id: LISTS.qualified.id, stage_id: uuid(55) });
    expect(written(A)).toMatchObject({ list_id: LISTS.qualified.id, stage_id: uuid(55), status: "restored", archived_at: null });
  });
  it.each([{ pipeline_id: "other" }, { stage_id: null as unknown as string }])("7. same list but broken (%o) is repaired", async (over) => {
    leadRows = [lead(A, "applications", over)];
    await patch({ assigned_to: NEW_ASSIGNEE, list_id: LISTS.applications.id });
    expectLanded(A, "applications");
  });
  it.each(["prospects", "applications"] as const)("8. the %s gate blocks an entering lead only", async (at) => {
    authenticateRequestMock.mockResolvedValue(executive);
    leadRows = [lead(A, at)];
    expect((await patch({ list_id: LISTS[at].id })).status).toBe(200);
    expect(readinessMock).not.toHaveBeenCalled();
    leadRows = [lead(A, at), lead(B, "staging")];
    const res = await patch({ list_id: LISTS[at].id });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain(B);
    expect(JSON.stringify(res.body)).not.toContain(A);
  });
  it("9. the audit keeps the old status, and the activity line stays readable", async () => {
    const line = (id: string) => describeAuditEvent({ action: "lead.updated", entity_type: "lead", changes: audit(id) as never }, () => "Ram");
    leadRows = [lead(A, "applications"), lead(B, "qualified")];
    readinessMock.mockResolvedValueOnce({ ready: true, missing: [] });
    await patch({ assigned_to: NEW_ASSIGNEE, list_id: LISTS.applications.id });
    expect(audit(B)).toMatchObject({ status_on_move: { old: "offer-received", new: "new-applicant" } });
    expect(audit(A)).not.toHaveProperty("status_on_move");
    expect(audit(A)).not.toHaveProperty("list");
    expect(line(A)).toMatchObject({ verb: "Assigned to" });
    createAuditLogMock.mockClear();
    leadRows = [lead(B, "qualified")];
    readinessMock.mockResolvedValueOnce({ ready: true, missing: [] });
    await patch({ list_id: LISTS.applications.id });
    expect(line(B)).toMatchObject({ verb: "Moved to", object: "applications" });
  });
  it("10. display ids and auto-enroll get movers only; the assignee hears about all", async () => {
    leadRows = [lead(A, "prospects"), lead(B, "qualified")];
    await patch({ assigned_to: NEW_ASSIGNEE, list_id: LISTS.prospects.id });
    expect(assignDisplayIdsMock).toHaveBeenCalledWith(expect.objectContaining({ leadIds: [B] }));
    expect(autoEnrollMock).toHaveBeenCalledTimes(1);
    expect(autoEnrollMock).toHaveBeenCalledWith(expect.objectContaining({ leadIds: [B] }));
    expect(notifyMock.mock.calls[0]?.[1]).toEqual(expect.arrayContaining([expect.objectContaining({ userId: NEW_ASSIGNEE, title: "2 leads assigned to you" })]));
  });
  it("503 and nothing written when the current Stages can't be read", async () => {
    sourceReadFails = true;
    leadRows = [lead(A, "applications")];
    expect((await patch({ assigned_to: NEW_ASSIGNEE, list_id: LISTS.prospects.id, list_auto: true })).status).toBe(503);
    expect(updates).toEqual([]);
  });
  it("rejects a list_auto that isn't a boolean", async () => {
    leadRows = [lead(A, "applications")];
    expect((await patch({ list_id: LISTS.prospects.id, list_auto: "yes" })).status).toBe(422);
    expect(updates).toEqual([]);
  });
});
