import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AuthContext } from "@/lib/api/auth";
import type { ResolvedPermissions } from "@/lib/api/permissions";
import { resetDestinationCatalogCache } from "@/lib/leads/destination-catalog";

const resolvePositionSlugMock = vi.fn(async () => null as string | null);
const getLeadMembershipMock = vi.fn(async () => [] as Array<{ branch_id: string; assigned_to: string | null; is_origin: boolean }>);
const syncOriginMembershipMock = vi.fn(async () => {});
const addLeadCollaboratorMock = vi.fn(async () => {});
const isLeadCollaboratorMock = vi.fn(async () => false);
const assignDisplayIdsMock = vi.fn(async () => {});
const ensureListPipelineMock = vi.fn(async () => null as string | null);
const getPipelineLandingStageMock = vi.fn(async () => null as { id: string; slug: string } | null);
const createAuditLogMock = vi.fn(async () => {});
const emitEventMock = vi.fn(async () => "event-1");
const createNotificationsExceptMock = vi.fn(async () => {});
const getTenantAdminRecipientsMock = vi.fn(async () => [] as string[]);
const sendLeadAssignedEmailMock = vi.fn(async () => {});
const processEmailForwardRulesMock = vi.fn(async () => {});
const onLeadsEnteredStageMock = vi.fn(async (...args: unknown[]) => {
  void args;
  return { stopped: 0, runsCreated: 0, leadsQueued: 0 };
});

vi.mock("@/lib/api/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/auth")>();
  return { ...actual, resolvePositionSlug: resolvePositionSlugMock };
});
vi.mock("@/lib/leads/branch-membership", () => ({
  getLeadMembership: getLeadMembershipMock,
  syncOriginMembership: syncOriginMembershipMock,
}));
vi.mock("@/lib/leads/collaborators", () => ({
  addLeadCollaborator: addLeadCollaboratorMock,
  isLeadCollaborator: isLeadCollaboratorMock,
}));
vi.mock("@/industries/_shared/features/outreach/lib/stage-auto-enroll", () => ({
  onLeadsEnteredStageSafe: onLeadsEnteredStageMock,
}));
vi.mock("@/lib/leads/assign-display-ids", () => ({
  assignDisplayIds: assignDisplayIdsMock,
}));
vi.mock("@/lib/leads/ensure-list-pipeline", () => ({
  ensureListPipeline: (...a: unknown[]) => (ensureListPipelineMock as unknown as (...x: unknown[]) => unknown)(...a),
}));
vi.mock("@/lib/leads/pipeline-stage", () => ({
  getPipelineLandingStage: getPipelineLandingStageMock,
}));
vi.mock("@/lib/api/audit", () => ({
  createAuditLog: createAuditLogMock,
  emitEvent: emitEventMock,
}));
vi.mock("@/lib/notifications", () => ({
  NotificationTypes: {
    LEAD_ASSIGNED: "lead.assigned",
    LEAD_UNASSIGNED: "lead.unassigned",
    LEAD_STAGE_CHANGED: "lead.stage_changed",
    FEE_CLAIMED: "lead.fee_claimed",
  },
  createNotificationsExcept: createNotificationsExceptMock,
  getTenantAdminRecipients: getTenantAdminRecipientsMock,
}));
vi.mock("@/lib/email/send-lead-assigned", () => ({
  sendLeadAssignedEmail: sendLeadAssignedEmailMock,
}));
const suggestEmailDuplicatesMock = vi.hoisted(() => vi.fn(async () => 0));
vi.mock("@/lib/leads/email-duplicate", () => ({ suggestEmailDuplicates: suggestEmailDuplicatesMock }));
vi.mock("@/lib/email/email-forward", () => ({
  processEmailForwardRules: processEmailForwardRulesMock,
}));
vi.mock("@/lib/logger", () => ({
  createRequestLogger: () => ({ info: vi.fn(), error: vi.fn() }),
}));

// Applications gate (fee + basic info + consent): readiness is its own unit-tested module;
// here we only prove applyLeadPatch consults it for forward moves into Applications.
const readinessMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/leads/applications-readiness", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/leads/applications-readiness")>();
  return { ...actual, checkApplicationsReadiness: readinessMock };
});

// ── Scripted fake supabase client ──────────────────────────────────────
// Keyed by table name; each table's rows are looked up by whichever `.eq()`
// filter the real code applies (usually "id" or "user_id"). Callers supply
// only the tables/rows their scenario touches — everything else 404s clean
// (maybeSingle -> null, single -> null+error) rather than throwing, so an
// unexercised code path just sees "not found" instead of crashing the test.
interface QueryState {
  table: string;
  eq: Record<string, unknown>;
  in: Record<string, unknown[]>;
  updateValues?: Record<string, unknown>;
  insertValues?: Record<string, unknown>;
}

type RowMap = Record<string, Record<string, unknown>>;

interface FakeDbOptions {
  leads?: Record<string, unknown>; // the existingLead row, keyed by id
  tenantUsers?: RowMap; // keyed by user_id
  leadLists?: RowMap; // keyed by id
  pipelineStages?: RowMap; // keyed by id
  checkInNotes?: number;
  countries?: Array<{ name: string }>; // the tenant's destination-country catalog (Settings → Destination Countries)
  leadAssignmentHistory?: Array<{ lead_id: string; to_user_id: string; from_user_id: string | null }>;
  tenants?: Record<string, unknown>;
  defaultBranchId?: string; // the tenant's is_default branch ("Global" for Admizz)
}

function makeFakeDb(opts: FakeDbOptions) {
  const inserts: Record<string, unknown[]> = {};
  const updates: Record<string, unknown[]> = {};

  function resolve(state: QueryState): { data: unknown; error: unknown; count?: number } {
    const { table } = state;

    if (table === "leads") {
      if (state.updateValues) {
        const merged = { ...(opts.leads ?? {}), ...state.updateValues };
        return { data: merged, error: null };
      }
      const id = state.eq.id as string | undefined;
      const row = id && opts.leads && opts.leads.id === id ? opts.leads : null;
      return { data: row, error: row ? null : { message: "not found" } };
    }

    if (table === "tenant_users") {
      if (state.in.user_id) {
        const rows = state.in.user_id
          .map((uid) => (opts.tenantUsers ?? {})[uid as string])
          .filter(Boolean)
          .map((r) => ({ user_id: r!.user_id, position_id: r!.position_id ?? null }));
        return { data: rows, error: null };
      }
      const uid = state.eq.user_id as string | undefined;
      const row = uid ? (opts.tenantUsers ?? {})[uid] ?? null : null;
      return { data: row, error: null };
    }

    if (table === "lead_lists") {
      const id = state.eq.id as string | undefined;
      const row = id ? (opts.leadLists ?? {})[id] ?? null : null;
      return { data: row, error: null };
    }

    if (table === "countries") {
      return { data: opts.countries ?? null, error: null };
    }

    if (table === "pipeline_stages") {
      const id = state.eq.id as string | undefined;
      if (id) return { data: (opts.pipelineStages ?? {})[id] ?? null, error: null };
      const slug = state.eq.slug as string | undefined;
      if (slug) {
        const match = Object.entries(opts.pipelineStages ?? {}).find(([, row]) => (row as { slug?: string }).slug === slug);
        return { data: match ? { id: match[0], ...(match[1] as object) } : null, error: null };
      }
      return { data: null, error: null };
    }

    if (table === "lead_assignment_history") {
      if (state.insertValues) {
        inserts.lead_assignment_history = inserts.lead_assignment_history ?? [];
        inserts.lead_assignment_history.push(state.insertValues);
        return { data: null, error: null };
      }
      const leadId = state.eq.lead_id as string | undefined;
      const toUserId = state.eq.to_user_id as string | undefined;
      const match = (opts.leadAssignmentHistory ?? []).find((h) => h.lead_id === leadId && h.to_user_id === toUserId);
      return { data: match ? { from_user_id: match.from_user_id } : null, error: null };
    }

    if (table === "lead_branches") {
      updates.lead_branches = updates.lead_branches ?? [];
      updates.lead_branches.push(state.updateValues ?? {});
      return { data: null, error: null };
    }

    if (table === "tenants") {
      return { data: opts.tenants ?? { name: "Test Tenant", primary_color: null }, error: null };
    }

    if (table === "branches") {
      return { data: opts.defaultBranchId && state.eq.is_default === true ? { id: opts.defaultBranchId } : null, error: null };
    }

    if (table === "lead_notes") {
      return { data: null, error: null, count: opts.checkInNotes ?? 0 };
    }

    // Any other table (pipelines, tenant_entities, branches, ...) not needed
    // by the scenarios below — clean "not found" rather than a throw.
    return { data: null, error: null };
  }

  function chain(table: string) {
    const state: QueryState = { table, eq: {}, in: {} };
    const builder = {
      select() {
        return builder;
      },
      eq(col: string, val: unknown) {
        state.eq[col] = val;
        return builder;
      },
      is() {
        return builder;
      },
      like() {
        return builder;
      },
      in(col: string, vals: unknown[]) {
        state.in[col] = vals;
        return builder;
      },
      order() {
        return builder;
      },
      limit() {
        return builder;
      },
      update(values: Record<string, unknown>) {
        state.updateValues = values;
        updates[table] = updates[table] ?? [];
        updates[table].push(values);
        return builder;
      },
      insert(values: Record<string, unknown>) {
        state.insertValues = values;
        inserts[table] = inserts[table] ?? [];
        inserts[table].push(values);
        return builder;
      },
      async single() {
        const r = resolve(state);
        return { data: r.data, error: r.data ? null : (r.error ?? { message: "not found" }) };
      },
      async maybeSingle() {
        const r = resolve(state);
        return { data: r.data, error: null };
      },
      then(onFulfilled: (v: { data: unknown; error: unknown }) => unknown, onRejected?: (e: unknown) => unknown) {
        return Promise.resolve(resolve(state)).then(onFulfilled, onRejected);
      },
    };
    return builder;
  }

  return {
    from: (table: string) => chain(table),
    auth: {
      admin: {
        getUserById: async () => ({ data: { user: { email: "assignee@example.com" } } }),
      },
    },
    _inserts: inserts,
    _updates: updates,
  };
}

vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: vi.fn(),
}));

async function setFakeDb(opts: FakeDbOptions) {
  const { createServiceClient } = await import("@/lib/supabase/server");
  const db = makeFakeDb(opts);
  (createServiceClient as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(db);
  return db;
}

function fixtureAuth(overrides: Partial<AuthContext> = {}): AuthContext {
  const permissions: ResolvedPermissions = {
    baseTier: "member",
    allowedNavKeys: null,
    pipelineAccess: "all",
    listAccess: "all",
    leadScope: "own",
    sharedPoolListIds: new Set(),
    canAssignLeads: false,
    canEditLeads: true,
    canManageApplications: false,
    canManageClasses: false,
    canManageHR: false,
    canManageProjects: false,
    canApproveTime: false,
    canManageBilling: false,
    canExport: false,
    canSendSms: false,
    dashboardWidgets: null,
    inboxBlocked: false,
    ...(overrides.permissions ?? {}),
  };
  return {
    userId: "user-1",
    email: "user1@example.com",
    tenantId: "tenant-1",
    role: "staff",
    industryId: "education_consultancy",
    positionId: "pos-1",
    positionSlug: null,
    branchId: null,
    branchMemberIds: [],
    plan: "free",
    entitlements: {} as AuthContext["entitlements"],
    ...overrides,
    permissions,
  };
}

const OPTS = { requestId: "req-1", ip: null, userAgent: null };

beforeEach(() => {
  resetDestinationCatalogCache();
  resolvePositionSlugMock.mockReset().mockResolvedValue(null);
  getLeadMembershipMock.mockReset().mockResolvedValue([]);
  syncOriginMembershipMock.mockClear();
  addLeadCollaboratorMock.mockClear();
  isLeadCollaboratorMock.mockReset().mockResolvedValue(false);
  assignDisplayIdsMock.mockClear();
  getPipelineLandingStageMock.mockReset().mockResolvedValue(null);
  ensureListPipelineMock.mockReset().mockResolvedValue(null);
  createAuditLogMock.mockClear();
  emitEventMock.mockClear();
  createNotificationsExceptMock.mockClear();
  getTenantAdminRecipientsMock.mockClear();
  sendLeadAssignedEmailMock.mockClear();
  processEmailForwardRulesMock.mockClear();
  onLeadsEnteredStageMock.mockClear();
  suggestEmailDuplicatesMock.mockClear();
});

describe("applyLeadPatch — governance branches", () => {
  it("counselor (member+own, no canAssignLeads) is blocked on assigned_to", async () => {
    await setFakeDb({ leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: null } });
    const auth = fixtureAuth({ permissions: { leadScope: "own", canAssignLeads: false } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { assigned_to: "other-user" }, OPTS);
    expect(outcome).toEqual({ kind: "forbidden" });
  });

  it("canAssignLeads caller may set assigned_to but is still blocked on branch_id", async () => {
    await setFakeDb({ leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: null } });
    const auth = fixtureAuth({ permissions: { leadScope: "own", canAssignLeads: true } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { assigned_to: "other-user", branch_id: "branch-2" }, OPTS);
    expect(outcome).toEqual({ kind: "forbidden" });
  });

  // EDGEX-174/175: non-assignee collaborators get a narrower allowance — status yes,
  // assignment/stage/phone/email no — layered inside applyLeadPatch, not requireLeadAccess.
  describe("non-assignee collaborator (EDGEX-174/175)", () => {
    const leadRow = { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "other-user", branch_id: null, list_id: null, status: "s" };
    const stageFixture = { pipelineStages: { "stage-contacted": { slug: "contacted", pipeline_id: "pipe-1", is_terminal: false } } };

    it("a non-collaborator, non-assignee own-scope member still gets a flat 403", async () => {
      await setFakeDb({ leads: leadRow, ...stageFixture });
      isLeadCollaboratorMock.mockResolvedValue(false);
      const auth = fixtureAuth({ permissions: { leadScope: "own", canEditLeads: true } as ResolvedPermissions });
      const { applyLeadPatch } = await import("./apply-lead-patch");
      const outcome = await applyLeadPatch(auth, "lead-1", { status: "contacted" }, OPTS);
      expect(outcome.kind).toBe("forbidden");
    });

    it("a collaborator may PATCH status", async () => {
      await setFakeDb({ leads: leadRow, ...stageFixture });
      isLeadCollaboratorMock.mockResolvedValue(true);
      const auth = fixtureAuth({ permissions: { leadScope: "own", canEditLeads: true } as ResolvedPermissions });
      const { applyLeadPatch } = await import("./apply-lead-patch");
      const outcome = await applyLeadPatch(auth, "lead-1", { status: "contacted" }, OPTS);
      expect(outcome.kind).toBe("ok");
    });

    // The Status dropdown (KeyInfoSection) actually PATCHes stage_id, not status — a
    // collaborator must be able to change it. list_id is the separate Stage/Revert/
    // Send-to-next control and stays blocked (see "forbidden from setting %s" below).
    it("a collaborator may PATCH stage_id (what the Status dropdown actually sends)", async () => {
      await setFakeDb({ leads: leadRow, ...stageFixture });
      isLeadCollaboratorMock.mockResolvedValue(true);
      const auth = fixtureAuth({ permissions: { leadScope: "own", canEditLeads: true } as ResolvedPermissions });
      const { applyLeadPatch } = await import("./apply-lead-patch");
      const outcome = await applyLeadPatch(auth, "lead-1", { stage_id: "stage-contacted" }, OPTS);
      expect(outcome.kind).toBe("ok");
    });

    it.each([
      ["list_id", "x"],
      ["assigned_to", "x"],
      ["branch_id", "x"],
      ["owner_id", "x"],
      ["entity_id", "x"],
      ["pipeline_id", "x"],
      ["phone", "+977 9800000000"],
      ["email", "new@example.com"],
    ])(
      "a collaborator is forbidden from setting %s",
      async (field, value) => {
        await setFakeDb({ leads: leadRow, ...stageFixture });
        isLeadCollaboratorMock.mockResolvedValue(true);
        const auth = fixtureAuth({ permissions: { leadScope: "own", canEditLeads: true } as ResolvedPermissions });
        const { applyLeadPatch } = await import("./apply-lead-patch");
        const outcome = await applyLeadPatch(auth, "lead-1", { [field]: value }, OPTS);
        expect(outcome.kind).toBe("forbidden");
      },
    );

    it("a collaborator may PATCH other profile fields (first_name, custom_fields, tags)", async () => {
      await setFakeDb({ leads: leadRow });
      isLeadCollaboratorMock.mockResolvedValue(true);
      const auth = fixtureAuth({ permissions: { leadScope: "own", canEditLeads: true } as ResolvedPermissions });
      const { applyLeadPatch } = await import("./apply-lead-patch");
      const outcome = await applyLeadPatch(auth, "lead-1", { first_name: "New Name", tags: ["vip"] }, OPTS);
      expect(outcome.kind).toBe("ok");
    });

    it("the assignee (not just a collaborator) keeps full edit access, including phone/email", async () => {
      await setFakeDb({ leads: { ...leadRow, assigned_to: "user-1" } });
      isLeadCollaboratorMock.mockResolvedValue(false);
      const auth = fixtureAuth({ permissions: { leadScope: "own", canEditLeads: true } as ResolvedPermissions });
      const { applyLeadPatch } = await import("./apply-lead-patch");
      const outcome = await applyLeadPatch(auth, "lead-1", { phone: "+977 9800000000", email: "new@example.com" }, OPTS);
      expect(outcome.kind).toBe("ok");
    });
  });

  it("§4.2 — a team-scoped manager CAN touch a lead assigned to their own branch member, even if the lead's own branch_id is stale/wrong", async () => {
    await setFakeDb({
      leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "member-x", branch_id: "branch-other", list_id: null },
      tenantUsers: { "member-y": { user_id: "member-y", branch_id: "branch-mgr", role: "staff", positions: { slug: "counselor" } } },
    });
    const auth = fixtureAuth({
      branchId: "branch-mgr",
      branchMemberIds: ["member-x"],
      permissions: { leadScope: "team", canAssignLeads: true } as ResolvedPermissions,
    });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { assigned_to: "member-y" }, OPTS);
    expect(outcome.kind).toEqual("ok");
  });

  it("§4.2 — a team-scoped manager cannot touch a lead that isn't in their branch and isn't assigned to any of their branch members", async () => {
    await setFakeDb({
      leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "member-x", branch_id: "branch-other", list_id: null },
      tenantUsers: { "member-y": { user_id: "member-y", branch_id: "branch-mgr", role: "staff", positions: { slug: "counselor" } } },
    });
    const auth = fixtureAuth({
      branchId: "branch-mgr",
      branchMemberIds: [],
      permissions: { leadScope: "team", canAssignLeads: true } as ResolvedPermissions,
    });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { assigned_to: "member-y" }, OPTS);
    expect(outcome).toEqual({ kind: "forbidden" });
  });

  it("§4.2 — a team-scoped manager cannot assign to a target outside their branch", async () => {
    await setFakeDb({
      leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: "branch-mgr", list_id: null },
      tenantUsers: { "member-outside": { user_id: "member-outside", branch_id: "branch-other", role: "staff", positions: { slug: "counselor" } } },
    });
    const auth = fixtureAuth({
      branchId: "branch-mgr",
      permissions: { leadScope: "team", canAssignLeads: true } as ResolvedPermissions,
    });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { assigned_to: "member-outside" }, OPTS);
    expect(outcome).toEqual({ kind: "forbidden" });
  });

  it("chain forward — an allowed chain target (lead-executive -> counselor, same branch) passes", async () => {
    await setFakeDb({
      leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: null, status: "s", lead_type: "lead" },
      tenantUsers: { "counselor-user": { user_id: "counselor-user", branch_id: "branch-1", role: "staff", positions: { slug: "counselor" } } },
    });
    const auth = fixtureAuth({
      positionSlug: "lead-executive",
      branchId: "branch-1",
      permissions: { leadScope: "own", canAssignLeads: true } as ResolvedPermissions,
    });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { assigned_to: "counselor-user" }, OPTS);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") {
      expect(outcome.lead.assigned_to).toBe("counselor-user");
      expect(outcome.previousValues.assigned_to).toBe("user-1");
    }
  });

  it("chain forward — a non-chain target is forbidden", async () => {
    await setFakeDb({
      leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: null },
      tenantUsers: { "other-branch-mgr": { user_id: "other-branch-mgr", branch_id: "branch-1", role: "branch-manager", positions: { slug: "branch-manager" } } },
    });
    const auth = fixtureAuth({
      positionSlug: "lead-executive",
      branchId: "branch-1",
      permissions: { leadScope: "own", canAssignLeads: true } as ResolvedPermissions,
    });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { assigned_to: "other-branch-mgr" }, OPTS);
    expect(outcome).toEqual({ kind: "forbidden" });
  });

  it("revert — reassigning to the previous holder is allowed", async () => {
    await setFakeDb({
      leads: {
        id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null,
        list_id: "list-b", status: "s", lead_type: "lead",
      },
      leadLists: {
        "list-a": { id: "list-a", slug: "list-a", name: "List A", pipeline_id: "pipe-x", is_archive: false, sort_order: 10, access: { mode: "all" } },
        "list-b": { id: "list-b", slug: "list-b", name: "List B", pipeline_id: "pipe-x", is_archive: false, sort_order: 20, access: { mode: "all" } },
      },
      leadAssignmentHistory: [{ lead_id: "lead-1", to_user_id: "user-1", from_user_id: "prev-holder" }],
      tenantUsers: {
        "prev-holder": { user_id: "prev-holder", branch_id: "branch-1", role: "staff", positions: { slug: "counselor" } },
      },
    });
    const auth = fixtureAuth({
      positionSlug: "counselor",
      branchId: "branch-1",
      permissions: { leadScope: "own", canAssignLeads: true } as ResolvedPermissions,
    });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    // caller isn't in tenantUsers map, but as the assignee we don't need memberCheck on the caller —
    // only the incoming assigned_to ("prev-holder") is looked up. Provide that above.
    const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "list-a", assigned_to: "prev-holder" }, OPTS);
    expect(outcome.kind).toBe("ok");
  });

  it("revert — reassigning to a non-peer is forbidden", async () => {
    await setFakeDb({
      leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: "list-b", status: "s" },
      leadLists: {
        "list-a": { id: "list-a", slug: "list-a", name: "List A", pipeline_id: "pipe-x", is_archive: false, sort_order: 10 },
        "list-b": { id: "list-b", slug: "list-b", name: "List B", pipeline_id: "pipe-x", is_archive: false, sort_order: 20 },
      },
      leadAssignmentHistory: [{ lead_id: "lead-1", to_user_id: "user-1", from_user_id: "prev-holder" }],
      tenantUsers: {
        "prev-holder": { user_id: "prev-holder", branch_id: "branch-1", role: "staff", positions: { slug: "counselor" } },
        "not-a-peer": { user_id: "not-a-peer", branch_id: "branch-1", role: "application-executive", positions: { slug: "application-executive" } },
      },
    });
    const auth = fixtureAuth({
      positionSlug: "counselor",
      branchId: "branch-1",
      permissions: { leadScope: "own", canAssignLeads: true } as ResolvedPermissions,
    });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "list-a", assigned_to: "not-a-peer" }, OPTS);
    expect(outcome).toEqual({ kind: "forbidden" });
  });

  it("revert — the first holder (no prior handoff) cannot revert", async () => {
    await setFakeDb({
      leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: "list-b", status: "s" },
      leadLists: {
        "list-a": { id: "list-a", slug: "list-a", name: "List A", pipeline_id: "pipe-x", is_archive: false, sort_order: 10 },
        "list-b": { id: "list-b", slug: "list-b", name: "List B", pipeline_id: "pipe-x", is_archive: false, sort_order: 20 },
      },
      leadAssignmentHistory: [], // no prior handoff recorded for user-1
      tenantUsers: {
        "someone-else": { user_id: "someone-else", branch_id: "branch-1", role: "staff", positions: { slug: "counselor" } },
      },
    });
    const auth = fixtureAuth({
      positionSlug: "counselor",
      branchId: "branch-1",
      permissions: { leadScope: "own", canAssignLeads: true } as ResolvedPermissions,
    });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "list-a", assigned_to: "someone-else" }, OPTS);
    expect(outcome).toEqual({ kind: "forbidden", message: "First holder cannot revert this lead" });
  });

  it("a list the caller cannot access is forbidden", async () => {
    await setFakeDb({
      leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: null },
      leadLists: {
        "admin-list": { id: "admin-list", slug: "admin-only", name: "Admin Only", is_archive: false, access: { mode: "allow", positionIds: ["some-other-position"] } },
      },
    });
    const auth = fixtureAuth({
      positionId: "pos-1",
      permissions: { leadScope: "own", listAccess: "all" } as ResolvedPermissions,
    });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "admin-list" }, OPTS);
    expect(outcome).toEqual({ kind: "forbidden" });
  });

  it("prospect gate — moving to Prospects without a qualifying academic record is a validation error", async () => {
    await setFakeDb({
      leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: "list-qualified", status: "s" },
      leadLists: {
        "list-qualified": { id: "list-qualified", slug: "qualified", name: "Qualified", is_archive: false, sort_order: 10 },
        "list-prospects": { id: "list-prospects", slug: "prospects", name: "Prospects", pipeline_id: "pipe-x", is_archive: false, sort_order: 20, access: { mode: "all" } },
      },
    });
    const auth = fixtureAuth({ permissions: { leadScope: "own" } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "list-prospects" }, OPTS);
    expect(outcome).toEqual({
      kind: "validation",
      errors: { academic: ["Add the student's highest qualification (%/GPA) before moving to Prospects."] },
    });
  });

  it("prospect gate — one patch carrying the highest qualification AND the move passes (the rule merges incoming values)", async () => {
    await setFakeDb({
      leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: "list-qualified", status: "s" },
      leadLists: {
        "list-qualified": { id: "list-qualified", slug: "qualified", name: "Qualified", is_archive: false, sort_order: 10 },
        "list-prospects": { id: "list-prospects", slug: "prospects", name: "Prospects", pipeline_id: "pipe-x", is_archive: false, sort_order: 20, access: { mode: "all" } },
      },
    });
    const auth = fixtureAuth({ permissions: { leadScope: "own" } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { bachelor_gpa: "3.2", list_id: "list-prospects" }, OPTS);
    expect(outcome.kind).toBe("ok");
  });

  it("prospect gate — a backward move (revert) into Prospects skips the gate for a non-bypass member", async () => {
    await setFakeDb({
      leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: "list-applications", status: "s", lead_type: "prospect" },
      leadLists: {
        "list-prospects": { id: "list-prospects", slug: "prospects", name: "Prospects", pipeline_id: "pipe-x", is_archive: false, sort_order: 20, access: { mode: "all" } },
        "list-applications": { id: "list-applications", slug: "applications", name: "Applications", pipeline_id: "pipe-x", is_archive: false, sort_order: 30, access: { mode: "all" } },
      },
      leadAssignmentHistory: [{ lead_id: "lead-1", to_user_id: "user-1", from_user_id: "prev-holder" }],
      tenantUsers: {
        "prev-holder": { user_id: "prev-holder", branch_id: "branch-1", role: "staff", positions: { slug: "counselor" } },
      },
    });
    const auth = fixtureAuth({
      positionSlug: "application-executive",
      branchId: "branch-1",
      permissions: { leadScope: "own", canAssignLeads: true } as ResolvedPermissions,
    });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "list-prospects", assigned_to: "prev-holder" }, OPTS);
    expect(outcome.kind).toBe("ok");
  });

  it("prospect gate — a move OUT of a staging list is a forward promotion, never exempted as a revert", async () => {
    await setFakeDb({
      leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: "list-staging", status: "s", lead_type: "lead" },
      leadLists: {
        "list-prospects": { id: "list-prospects", slug: "prospects", name: "Prospects", pipeline_id: "pipe-x", is_archive: false, sort_order: 20, access: { mode: "all" } },
        // staging list whose sort_order is (oddly) ABOVE Prospects — must still not look like a revert
        "list-staging": { id: "list-staging", slug: "migration-qc", name: "Migration QC", pipeline_id: "pipe-x", is_archive: false, is_staging: true, sort_order: 99, access: { mode: "all" } },
      },
    });
    const auth = fixtureAuth({ permissions: { leadScope: "own" } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "list-prospects" }, OPTS);
    expect(outcome).toMatchObject({ kind: "validation" });
  });

  // Regression guard for PRs #235/#236, whose bypass lived in the PATCH route
  // before Phase 4B extracted that route's body into apply-lead-patch.ts. The
  // extraction predated the bypass, so rebasing onto stage dropped it here
  // silently — this file was new on the branch, so git merged it clean while
  // the only conflict surfaced in the route it came from. These three assert
  // the bypass survives any future move of this logic.
  const PROSPECT_MOVE_DB = {
    leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: "list-qualified", status: "s" },
    leadLists: {
      "list-qualified": { id: "list-qualified", slug: "qualified", name: "Qualified", is_archive: false, sort_order: 10 },
      "list-prospects": { id: "list-prospects", slug: "prospects", name: "Prospects", pipeline_id: "pipe-x", is_archive: false, sort_order: 20, access: { mode: "all" } },
    },
  };

  describe("applications gate — fee + basic info + consent before entering Applications", () => {
    const APPLICATIONS_DB = (currentListId: string) => ({
      leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: currentListId, status: "s", lead_type: "prospect" },
      leadLists: {
        "list-prospects": { id: "list-prospects", slug: "prospects", name: "Prospects", pipeline_id: "pipe-x", is_archive: false, sort_order: 20, access: { mode: "all" } },
        "list-applications": { id: "list-applications", slug: "applications", name: "Applications", pipeline_id: "pipe-x", is_archive: false, sort_order: 30, access: { mode: "all" } },
        "list-enrolled": { id: "list-enrolled", slug: "enrolled", name: "Enrolled", pipeline_id: "pipe-x", is_archive: false, sort_order: 40, access: { mode: "all" } },
      },
    });

    beforeEach(() => readinessMock.mockReset());

    it("blocks a forward move when something is missing, and says what", async () => {
      await setFakeDb(APPLICATIONS_DB("list-prospects"));
      readinessMock.mockResolvedValue({ ready: false, missing: ["Processing fee", "Consent signed"] });
      const auth = fixtureAuth({ permissions: { leadScope: "own" } as ResolvedPermissions });
      const { applyLeadPatch } = await import("./apply-lead-patch");
      const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "list-applications" }, OPTS);
      expect(outcome).toEqual({
        kind: "validation",
        errors: {
          applications: ["Before moving to Applications, complete: Processing fee, Consent signed."],
          applications_missing: ["Processing fee", "Consent signed"],
        },
      });
    });

    it("an owner is NOT exempt (no bypass for anyone)", async () => {
      await setFakeDb(APPLICATIONS_DB("list-prospects"));
      readinessMock.mockResolvedValue({ ready: false, missing: ["Consent signed"] });
      const auth = fixtureAuth({ role: "owner", permissions: { baseTier: "owner", leadScope: "all" } as ResolvedPermissions });
      const { applyLeadPatch } = await import("./apply-lead-patch");
      const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "list-applications" }, OPTS);
      expect(outcome.kind).toBe("validation");
    });

    it("allows the move once everything is done", async () => {
      await setFakeDb(APPLICATIONS_DB("list-prospects"));
      readinessMock.mockResolvedValue({ ready: true, missing: [] });
      const auth = fixtureAuth({ permissions: { leadScope: "own" } as ResolvedPermissions });
      const { applyLeadPatch } = await import("./apply-lead-patch");
      const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "list-applications" }, OPTS);
      expect(outcome.kind).toBe("ok");
    });

    it("passes the in-flight fee to the readiness check (fee set + stage move in one request)", async () => {
      await setFakeDb(APPLICATIONS_DB("list-prospects"));
      readinessMock.mockResolvedValue({ ready: true, missing: [] });
      const auth = fixtureAuth({ role: "owner", permissions: { baseTier: "owner", leadScope: "all" } as ResolvedPermissions });
      const { applyLeadPatch } = await import("./apply-lead-patch");
      const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "list-applications", pre_app_fee_status: "paid" }, OPTS);
      expect(outcome.kind).toBe("ok");
      expect(readinessMock).toHaveBeenCalledWith(
        expect.anything(), expect.anything(), "lead-1",
        expect.objectContaining({ pre_app_fee_status: "paid" }),
      );
    });

    it("a backward move into Applications is not gated", async () => {
      await setFakeDb(APPLICATIONS_DB("list-enrolled"));
      readinessMock.mockResolvedValue({ ready: false, missing: ["Processing fee"] });
      const auth = fixtureAuth({ permissions: { leadScope: "own" } as ResolvedPermissions });
      const { applyLeadPatch } = await import("./apply-lead-patch");
      const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "list-applications" }, OPTS);
      expect(readinessMock).not.toHaveBeenCalled();
      expect(outcome.kind).not.toBe("validation");
    });
  });

  it("prospect gate — an owner may move an unqualified lead to Prospects (bypass)", async () => {
    await setFakeDb(PROSPECT_MOVE_DB);
    const auth = fixtureAuth({ permissions: { leadScope: "all", baseTier: "owner" } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "list-prospects" }, OPTS);
    expect(outcome.kind).not.toBe("validation");
  });

  it("prospect gate — an admin may move an unqualified lead to Prospects (bypass)", async () => {
    await setFakeDb(PROSPECT_MOVE_DB);
    const auth = fixtureAuth({ permissions: { leadScope: "all", baseTier: "admin" } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "list-prospects" }, OPTS);
    expect(outcome.kind).not.toBe("validation");
  });

  it("prospect gate — a branch-manager may move an unqualified lead to Prospects (bypass)", async () => {
    await setFakeDb(PROSPECT_MOVE_DB);
    const auth = fixtureAuth({
      positionSlug: "branch-manager",
      permissions: { leadScope: "all" } as ResolvedPermissions,
    });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "list-prospects" }, OPTS);
    expect(outcome.kind).not.toBe("validation");
  });

  it("happy path — a forward stage move returns previousValues with the pre-move list_id/status/stage_id/pipeline_id", async () => {
    await setFakeDb({
      leads: {
        id: "lead-1", pipeline_id: "pipe-old", assigned_to: "user-2", branch_id: null,
        list_id: "list-current", status: "qualified", stage_id: "stage-cur", lead_type: "lead", archive_reason: null, archived_at: null,
      },
      leadLists: {
        "list-current": { id: "list-current", slug: "current", name: "Pre-qualified", pipeline_id: "pipe-old", is_archive: false, sort_order: 10 },
        "list-target": { id: "list-target", slug: "qualified", name: "Qualified", pipeline_id: "pipe-new", is_archive: false, sort_order: 20, access: { mode: "all" } },
      },
      pipelineStages: { "stage-landing": { is_terminal: false } },
    });
    getPipelineLandingStageMock.mockResolvedValue({ id: "stage-landing", slug: "new" });
    const auth = fixtureAuth({ role: "owner", permissions: { baseTier: "owner", leadScope: "all" } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "list-target" }, OPTS);

    expect(outcome.kind).toBe("ok");
    if (outcome.kind !== "ok") return;
    expect(outcome.previousValues).toMatchObject({
      list_id: "list-current",
      status: "qualified",
      stage_id: "stage-cur",
      pipeline_id: "pipe-old",
    });
    expect(outcome.changes.list).toEqual({ old: "Pre-qualified", new: "Qualified" });
    expect(outcome.changes.list_id).toBeUndefined();
    expect(outcome.lead.pipeline_id).toBe("pipe-new");
    expect(outcome.lead.stage_id).toBe("stage-landing");
    expect(outcome.lead.status).toBe("new");
  });

  // Client report (Manish, Nov 2026): a Stage created from "Add/Edit stages" ("Enrolled") has no pipeline, so moving a
  // lead into it used to write pipeline_id = NULL and fail ("Failed to update lead").
  const ENROLLED_DB = {
    leads: { id: "lead-1", pipeline_id: "pipe-old", assigned_to: "user-2", branch_id: null, list_id: "list-current", status: "new", stage_id: "stage-cur", lead_type: "lead" },
    leadLists: {
      "list-current": { id: "list-current", slug: "applications", name: "Applications", pipeline_id: "pipe-old", is_archive: false, sort_order: 30 },
      "list-enrolled": { id: "list-enrolled", slug: "enrolled", name: "Enrolled", pipeline_id: null, is_archive: false, sort_order: 99, access: { mode: "all" } },
    },
  };

  it("a move into a stage with no pipeline builds one first, then lands the lead on it", async () => {
    await setFakeDb(ENROLLED_DB);
    ensureListPipelineMock.mockResolvedValue("pipe-enrolled");
    getPipelineLandingStageMock.mockResolvedValue({ id: "stage-new", slug: "new" });
    const auth = fixtureAuth({ role: "owner", permissions: { baseTier: "owner", leadScope: "all" } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "list-enrolled" }, OPTS);

    expect(ensureListPipelineMock).toHaveBeenCalledTimes(1);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind !== "ok") return;
    expect(outcome.lead.pipeline_id).toBe("pipe-enrolled");
    expect(outcome.lead.stage_id).toBe("stage-new");
    expect(outcome.lead.status).toBe("new");
  });

  it("if the stage's pipeline can't be built it says so clearly and never blanks the lead's pipeline", async () => {
    const db = await setFakeDb(ENROLLED_DB);
    ensureListPipelineMock.mockResolvedValue(null);
    const auth = fixtureAuth({ role: "owner", permissions: { baseTier: "owner", leadScope: "all" } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "list-enrolled" }, OPTS);

    expect(outcome.kind).toBe("validation");
    expect(((db._updates.leads ?? []) as Array<Record<string, unknown>>).some((u) => u.pipeline_id === null)).toBe(false);
  });

  it("System Activity — a stage move records who holds the lead (even when the assignee didn't change), and undo data is untouched", async () => {
    await setFakeDb({
      leads: {
        id: "lead-1", pipeline_id: "pipe-old", assigned_to: "user-2", branch_id: null,
        list_id: "list-current", status: "qualified", stage_id: "stage-cur", lead_type: "lead", archive_reason: null, archived_at: null,
      },
      leadLists: {
        "list-current": { id: "list-current", slug: "current", name: "Pre-qualified", pipeline_id: "pipe-old", is_archive: false, sort_order: 10 },
        "list-target": { id: "list-target", slug: "qualified", name: "Qualified", pipeline_id: "pipe-new", is_archive: false, sort_order: 20, access: { mode: "all" } },
      },
      pipelineStages: { "stage-landing": { is_terminal: false } },
    });
    getPipelineLandingStageMock.mockResolvedValue({ id: "stage-landing", slug: "new" });
    const auth = fixtureAuth({ role: "owner", permissions: { baseTier: "owner", leadScope: "all" } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "list-target" }, OPTS);

    expect(outcome.kind).toBe("ok");
    if (outcome.kind !== "ok") return;
    expect(outcome.changes.assigned_to).toBeUndefined(); // the assignee did not change…
    expect(outcome.changes.holder).toEqual({ old: null, new: "user-2" }); // …but the holder is still recorded
    expect(outcome.previousValues).not.toHaveProperty("holder"); // undo only ever restores real columns
    const logged = createAuditLogMock.mock.calls.at(-1) as unknown as [{ changes: Record<string, unknown> }];
    expect(logged[0].changes.holder).toEqual({ old: null, new: "user-2" });
  });

  it("stage auto-enroll — a real stage change hands the move (from -> to) to the auto-enroll helper", async () => {
    await setFakeDb({
      leads: {
        id: "lead-1", pipeline_id: "pipe-old", assigned_to: "user-2", branch_id: null,
        list_id: "list-current", status: "qualified", stage_id: "stage-cur", lead_type: "lead", archive_reason: null, archived_at: null,
      },
      leadLists: {
        "list-current": { id: "list-current", slug: "current", name: "Pre-qualified", pipeline_id: "pipe-old", is_archive: false, sort_order: 10 },
        "list-target": { id: "list-target", slug: "qualified", name: "Qualified", pipeline_id: "pipe-new", is_archive: false, sort_order: 20, access: { mode: "all" } },
      },
      pipelineStages: { "stage-landing": { is_terminal: false } },
    });
    getPipelineLandingStageMock.mockResolvedValue({ id: "stage-landing", slug: "new" });
    const auth = fixtureAuth({ role: "owner", permissions: { baseTier: "owner", leadScope: "all" } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { list_id: "list-target" }, OPTS);

    expect(outcome.kind).toBe("ok");
    expect(onLeadsEnteredStageMock).toHaveBeenCalledTimes(1);
    expect(onLeadsEnteredStageMock).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      leadIds: ["lead-1"],
      fromListId: "list-current",
      toListId: "list-target",
    });
  });

  it("stage auto-enroll — a patch that does not change the stage never calls the helper", async () => {
    await setFakeDb({
      leads: {
        id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-2", branch_id: null,
        list_id: "list-current", status: "qualified", stage_id: "stage-cur", lead_type: "lead", archive_reason: null, archived_at: null,
      },
      leadLists: {
        "list-current": { id: "list-current", slug: "current", name: "Pre-qualified", pipeline_id: "pipe-1", is_archive: false, sort_order: 10 },
      },
    });
    const auth = fixtureAuth({ role: "owner", permissions: { baseTier: "owner", leadScope: "all" } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { intake_source: "walk-in" }, OPTS);

    expect(outcome.kind).toBe("ok");
    expect(onLeadsEnteredStageMock).not.toHaveBeenCalled();
  });
});

describe("applyLeadPatch — Lead Source lock (owner/admin only)", () => {
  const SOURCE_DB = {
    leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: null },
  };

  it.each([
    ["intake_source", "google"],
    ["intake_medium", "cpc"],
    ["intake_account", "acct-9"],
    ["intake_campaign", "spring-2026"],
  ])("counselor with lead access is forbidden from setting %s", async (field, value) => {
    await setFakeDb(SOURCE_DB);
    const auth = fixtureAuth({ permissions: { leadScope: "own", canEditLeads: true } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { [field]: value }, OPTS);
    expect(outcome).toEqual({ kind: "forbidden", message: "Only an owner or admin can edit the lead source." });
  });

  it("owner can edit intake_source", async () => {
    await setFakeDb(SOURCE_DB);
    const auth = fixtureAuth({ role: "owner", permissions: { baseTier: "owner", leadScope: "all" } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { intake_source: "referral" }, OPTS);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") expect(outcome.lead.intake_source).toBe("referral");
  });

  it("admin can edit intake_campaign", async () => {
    await setFakeDb(SOURCE_DB);
    const auth = fixtureAuth({ role: "admin", permissions: { baseTier: "admin", leadScope: "all" } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { intake_campaign: "fall-2026" }, OPTS);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") expect(outcome.lead.intake_campaign).toBe("fall-2026");
  });

  it("non-admin patching an allowed non-source field on an assigned lead still succeeds (regression)", async () => {
    await setFakeDb(SOURCE_DB);
    const auth = fixtureAuth({ permissions: { leadScope: "own", canEditLeads: true } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { city: "Kathmandu" }, OPTS);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") expect(outcome.lead.city).toBe("Kathmandu");
  });
});

describe("applyLeadPatch — Processing fee lock (owner/admin only)", () => {
  const FEE_DB = {
    leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: null },
  };

  it.each([
    ["pre_app_fee_status", "paid"],
    ["pre_app_fee_amount", 5000],
    ["pre_app_fee_notes", "cash received"],
  ])("assignee with ordinary lead-edit access is forbidden from setting %s", async (field, value) => {
    await setFakeDb(FEE_DB);
    const auth = fixtureAuth({ permissions: { leadScope: "own", canEditLeads: true } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { [field]: value }, OPTS);
    expect(outcome).toEqual({ kind: "forbidden", message: "Only an owner or admin can edit the processing fee." });
  });

  it("team-scoped branch manager is also forbidden from setting the fee (stricter than ADMIN_ONLY_FIELDS)", async () => {
    await setFakeDb(FEE_DB);
    const auth = fixtureAuth({ permissions: { leadScope: "team", canEditLeads: true, canAssignLeads: true } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { pre_app_fee_status: "paid" }, OPTS);
    expect(outcome).toEqual({ kind: "forbidden", message: "Only an owner or admin can edit the processing fee." });
  });

  it("owner can set pre_app_fee_status", async () => {
    await setFakeDb(FEE_DB);
    const auth = fixtureAuth({ role: "owner", permissions: { baseTier: "owner", leadScope: "all" } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { pre_app_fee_status: "paid", pre_app_fee_amount: 5000 }, OPTS);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") {
      expect(outcome.lead.pre_app_fee_status).toBe("paid");
      expect(outcome.lead.pre_app_fee_amount).toBe(5000);
    }
  });

  it("admin can set pre_app_fee_notes", async () => {
    await setFakeDb(FEE_DB);
    const auth = fixtureAuth({ role: "admin", permissions: { baseTier: "admin", leadScope: "all" } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(auth, "lead-1", { pre_app_fee_notes: "verified with student" }, OPTS);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") expect(outcome.lead.pre_app_fee_notes).toBe("verified with student");
  });
});

describe("applyLeadPatch — Processing fee: counsellor reports, admin verifies", () => {
  const LEAD = { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: null };
  const counsellor = () => fixtureAuth({ permissions: { leadScope: "own", canEditLeads: true } as ResolvedPermissions });
  const admin = () =>
    fixtureAuth({ role: "admin", permissions: { baseTier: "admin", leadScope: "all" } as ResolvedPermissions });

  beforeEach(() => {
    createNotificationsExceptMock.mockClear();
    getTenantAdminRecipientsMock.mockReset();
    getTenantAdminRecipientsMock.mockResolvedValue(["owner-1", "admin-1"]);
  });

  it("a counsellor can report a received fee as 'claimed' with an amount", async () => {
    await setFakeDb({ leads: LEAD });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(
      counsellor(),
      "lead-1",
      { pre_app_fee_status: "claimed", pre_app_fee_amount: 5000, pre_app_fee_notes: "receipt 12" },
      OPTS,
    );
    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") {
      expect(outcome.lead.pre_app_fee_status).toBe("claimed");
      expect(outcome.lead.pre_app_fee_amount).toBe(5000);
    }
  });

  it("notifies the owners/admins (not the counsellor) when a fee is claimed", async () => {
    await setFakeDb({ leads: LEAD });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    await applyLeadPatch(counsellor(), "lead-1", { pre_app_fee_status: "claimed", pre_app_fee_amount: 5000 }, OPTS);
    expect(createNotificationsExceptMock).toHaveBeenCalledTimes(1);
    const [actorId, params] = createNotificationsExceptMock.mock.calls[0] as unknown as [string, Array<{ userId: string; type: string }>];
    expect(actorId).toBe("user-1");
    expect(params.map((p) => p.userId)).toEqual(["owner-1", "admin-1"]);
    expect(params.every((p) => p.type === "lead.fee_claimed")).toBe(true);
  });

  it("still saves the claim when the admin notification fails", async () => {
    getTenantAdminRecipientsMock.mockRejectedValue(new Error("db down"));
    await setFakeDb({ leads: LEAD });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(counsellor(), "lead-1", { pre_app_fee_status: "claimed", pre_app_fee_amount: 5000 }, OPTS);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") expect(outcome.lead.pre_app_fee_status).toBe("claimed");
  });

  it.each(["paid", "unpaid", "waiver"])("a counsellor is still forbidden from setting the status to %s", async (status) => {
    await setFakeDb({ leads: LEAD });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(counsellor(), "lead-1", { pre_app_fee_status: status }, OPTS);
    expect(outcome).toEqual({ kind: "forbidden", message: "Only an owner or admin can edit the processing fee." });
  });

  it("a counsellor cannot overwrite a fee an admin already recorded", async () => {
    await setFakeDb({ leads: { ...LEAD, pre_app_fee_status: "paid", pre_app_fee_amount: 5000 } });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(counsellor(), "lead-1", { pre_app_fee_status: "claimed", pre_app_fee_amount: 1 }, OPTS);
    expect(outcome).toEqual({ kind: "forbidden", message: "Only an owner or admin can edit the processing fee." });
  });

  it("a counsellor can update their own earlier claim", async () => {
    await setFakeDb({ leads: { ...LEAD, pre_app_fee_status: "claimed", pre_app_fee_amount: 4000 } });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(counsellor(), "lead-1", { pre_app_fee_status: "claimed", pre_app_fee_amount: 5000 }, OPTS);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") expect(outcome.lead.pre_app_fee_amount).toBe(5000);
  });

  it("an admin can verify a claim (claimed -> paid) and keeps the amount", async () => {
    await setFakeDb({ leads: { ...LEAD, pre_app_fee_status: "claimed", pre_app_fee_amount: 5000 } });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(admin(), "lead-1", { pre_app_fee_status: "paid", pre_app_fee_amount: 5000 }, OPTS);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") expect(outcome.lead.pre_app_fee_status).toBe("paid");
    expect(createNotificationsExceptMock).not.toHaveBeenCalled();
  });

  it("an admin can reject a claim (claimed -> unpaid), which clears the amount", async () => {
    await setFakeDb({ leads: { ...LEAD, pre_app_fee_status: "claimed", pre_app_fee_amount: 5000 } });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(admin(), "lead-1", { pre_app_fee_status: "unpaid" }, OPTS);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") {
      expect(outcome.lead.pre_app_fee_status).toBe("unpaid");
      expect(outcome.lead.pre_app_fee_amount).toBeNull();
    }
  });
});

describe("applyLeadPatch — a Global lead becomes the assignee's branch lead", () => {
  const ownerAuth = () =>
    fixtureAuth({ role: "owner", permissions: { baseTier: "owner", leadScope: "all", canAssignLeads: true } as ResolvedPermissions });
  const member = (branch: string | null) => ({
    "member-y": { user_id: "member-y", branch_id: branch, role: "staff", positions: { slug: "counselor" } },
  });
  const leadIn = (branch: string | null) => ({ id: "lead-1", pipeline_id: "pipe-1", assigned_to: null, branch_id: branch, list_id: null });
  const branchUpdates = (db: Awaited<ReturnType<typeof setFakeDb>>) =>
    (db._updates.leads ?? []).filter((u) => "branch_id" in (u as Record<string, unknown>));

  it("Global -> Birgunj: branch_id moves, and the origin row follows to the new branch + assignee", async () => {
    const db = await setFakeDb({ leads: leadIn("global"), tenantUsers: member("birgunj"), defaultBranchId: "global" });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(ownerAuth(), "lead-1", { assigned_to: "member-y" }, OPTS);

    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") expect(outcome.lead.branch_id).toBe("birgunj");
    expect(branchUpdates(db)).toHaveLength(1);
    expect(syncOriginMembershipMock).toHaveBeenCalledWith(expect.anything(), "tenant-1", "lead-1", "birgunj", "member-y");
  });

  it("an existing KTM lead reassigned to Birgunj keeps KTM (only Global leads move)", async () => {
    const db = await setFakeDb({ leads: leadIn("ktm"), tenantUsers: member("birgunj"), defaultBranchId: "global" });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(ownerAuth(), "lead-1", { assigned_to: "member-y" }, OPTS);

    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") expect(outcome.lead.branch_id).toBe("ktm");
    expect(branchUpdates(db)).toHaveLength(0);
  });

  it("assigned to someone with no branch (owner/admin): the lead stays in Global", async () => {
    const db = await setFakeDb({ leads: leadIn("global"), tenantUsers: member(null), defaultBranchId: "global" });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(ownerAuth(), "lead-1", { assigned_to: "member-y" }, OPTS);

    expect(outcome.kind).toBe("ok");
    expect(branchUpdates(db)).toHaveLength(0);
  });

  it("an explicit branch_id from the caller is never overridden", async () => {
    const db = await setFakeDb({ leads: leadIn("global"), tenantUsers: member("birgunj"), defaultBranchId: "global" });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(ownerAuth(), "lead-1", { assigned_to: "member-y", branch_id: "ktm" }, OPTS);

    // (the fake returns "not found" for the branches table, so the branch_id validation may reject it —
    // either way, the automatic move must not have written "birgunj")
    expect(branchUpdates(db).some((u) => (u as { branch_id: string }).branch_id === "birgunj")).toBe(false);
    expect(["ok", "validation"]).toContain(outcome.kind);
  });

  it("unassigning never moves a lead", async () => {
    const db = await setFakeDb({ leads: leadIn("global"), tenantUsers: member("birgunj"), defaultBranchId: "global" });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    await applyLeadPatch(ownerAuth(), "lead-1", { assigned_to: null }, OPTS);
    expect(branchUpdates(db)).toHaveLength(0);
  });
});

// The fields the client lost (Oct 2026): qualification address / awarding body / start & end date / stream (migration 236) and financial
// details (migration 239) were rejected by this pipeline, so the Student Details pop-up could not save them.
describe("applyLeadPatch — student record columns (migrations 236 + 239)", () => {
  const LEAD = { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: null, status: "s" };
  const written = (db: Awaited<ReturnType<typeof setFakeDb>>) => ((db._updates.leads ?? []) as Array<Record<string, unknown>>);

  it("saves them, trimmed, for the counselor who owns the lead", async () => {
    const db = await setFakeDb({ leads: LEAD });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(
      fixtureAuth(),
      "lead-1",
      {
        see_address: "  Baneshwor, Kathmandu ",
        see_awarding_body: "NEB",
        see_start_date: "2014-04-01",
        see_end_date: "2019-03-31",
        plus_two_stream_faculty: "Science",
        bachelor_address: "Lalitpur",
        masters_end_date: "2025-06-30",
        sponsor_name: " Uncle ",
        source_of_funds: "Bank loan",
      },
      OPTS,
    );
    expect(outcome.kind).toBe("ok");
    expect(written(db)[0]).toMatchObject({
      see_address: "Baneshwor, Kathmandu",
      see_awarding_body: "NEB",
      see_start_date: "2014-04-01",
      see_end_date: "2019-03-31",
      plus_two_stream_faculty: "Science",
      bachelor_address: "Lalitpur",
      masters_end_date: "2025-06-30",
      sponsor_name: "Uncle",
      source_of_funds: "Bank loan",
    });
  });

  it("an emptied field is cleared (null), not left as an empty string", async () => {
    const db = await setFakeDb({ leads: LEAD });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(fixtureAuth(), "lead-1", { see_address: "   ", see_start_date: "", sponsor_name: null }, OPTS);
    expect(outcome.kind).toBe("ok");
    expect(written(db)[0]).toMatchObject({ see_address: null, see_start_date: null, sponsor_name: null });
  });

  it("rejects a bad date per column and writes nothing (a bad DATE would otherwise be an opaque 500)", async () => {
    const db = await setFakeDb({ leads: LEAD });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(fixtureAuth(), "lead-1", { see_start_date: "04/01/2014", bachelor_end_date: "2023-02-30", see_address: "ok" }, OPTS);
    expect(outcome).toEqual({
      kind: "validation",
      errors: { see_start_date: ["Must be a valid date (YYYY-MM-DD)"], bachelor_end_date: ["Must be a valid date (YYYY-MM-DD)"] },
    });
    expect(written(db)).toHaveLength(0);
  });

  it("rejects text that is too long", async () => {
    const db = await setFakeDb({ leads: LEAD });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(fixtureAuth(), "lead-1", { masters_address: "x".repeat(501) }, OPTS);
    expect(outcome).toMatchObject({ kind: "validation", errors: { masters_address: [expect.stringContaining("500")] } });
    expect(written(db)).toHaveLength(0);
  });

  it("an own-scope counselor cannot write them on a lead that is not theirs (the existing scope rule still applies)", async () => {
    const db = await setFakeDb({ leads: { ...LEAD, assigned_to: "someone-else" } });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(fixtureAuth(), "lead-1", { see_address: "x" }, OPTS);
    expect(outcome.kind).not.toBe("ok");
    expect(written(db)).toHaveLength(0);
  });

  it("only real columns pass through — an unknown key is not written", async () => {
    const db = await setFakeDb({ leads: LEAD });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    await applyLeadPatch(fixtureAuth(), "lead-1", { see_address: "ok", see_not_a_column: "x", tenant_id: "other-tenant" }, OPTS);
    const w = written(db)[0] ?? {};
    expect(w).toMatchObject({ see_address: "ok" });
    expect(w).not.toHaveProperty("see_not_a_column");
    expect(w).not.toHaveProperty("tenant_id");
  });
});


describe("applyLeadPatch — callback_due_at (EDGEX-87 call-back booking)", () => {
  const CB_LEAD = { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: null, callback_due_at: null };
  const written = (db: Awaited<ReturnType<typeof setFakeDb>>) => ((db._updates.leads ?? []) as Array<Record<string, unknown>>);
  const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

  it("writes a valid future call-back and records it in the audit diff (old → new)", async () => {
    const db = await setFakeDb({ leads: CB_LEAD });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const at = inHours(26);
    const outcome = await applyLeadPatch(fixtureAuth(), "lead-1", { callback_due_at: at }, OPTS);
    expect(outcome.kind).toBe("ok");
    expect(written(db)[0]).toMatchObject({ callback_due_at: at });
    if (outcome.kind === "ok") expect(outcome.changes.callback_due_at).toEqual({ old: null, new: at });
  });

  it("null clears it", async () => {
    const db = await setFakeDb({ leads: { ...CB_LEAD, callback_due_at: inHours(2) } });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(fixtureAuth(), "lead-1", { callback_due_at: null }, OPTS);
    expect(outcome.kind).toBe("ok");
    expect(written(db)[0]).toMatchObject({ callback_due_at: null });
  });

  it("rejects a time more than 5 minutes in the past", async () => {
    const db = await setFakeDb({ leads: CB_LEAD });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(fixtureAuth(), "lead-1", { callback_due_at: inHours(-1) }, OPTS);
    expect(outcome).toMatchObject({ kind: "validation", errors: { callback_due_at: [expect.stringContaining("past")] } });
    expect(written(db)).toHaveLength(0);
  });

  it("rejects a time more than 90 days ahead, and garbage", async () => {
    const db = await setFakeDb({ leads: CB_LEAD });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const far = await applyLeadPatch(fixtureAuth(), "lead-1", { callback_due_at: inHours(24 * 91) }, OPTS);
    expect(far).toMatchObject({ kind: "validation", errors: { callback_due_at: [expect.stringContaining("90 days")] } });
    const bad = await applyLeadPatch(fixtureAuth(), "lead-1", { callback_due_at: "tomorrow-ish" }, OPTS);
    expect(bad.kind).toBe("validation");
    expect(written(db)).toHaveLength(0);
  });

  it("follows the existing edit rules: an own-scope counselor cannot book a call-back on someone else's lead", async () => {
    const db = await setFakeDb({ leads: { ...CB_LEAD, assigned_to: "someone-else" } });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(fixtureAuth(), "lead-1", { callback_due_at: inHours(5) }, OPTS);
    expect(outcome.kind).not.toBe("ok");
    expect(written(db)).toHaveLength(0);
  });
});

describe("applyLeadPatch — systemActor (smart assignment runs as the owner but must not look like the owner)", () => {
  const LEAD = { id: "lead-1", pipeline_id: "pipe-1", assigned_to: null, branch_id: null, list_id: null, first_name: "Sujan", last_name: "Rai", email: null };
  const ownerAuth = () => fixtureAuth({ userId: "owner-1", email: "owner@x.com", role: "owner", permissions: { baseTier: "owner", leadScope: "all", canAssignLeads: true } as ResolvedPermissions });
  const actor = { key: "smart_assignment", label: "Smart assignment", decisionId: "dec-9" };
  const ASHA = { asha: { user_id: "asha", branch_id: null, role: "staff", positions: { slug: "lead-caller" } } };

  beforeEach(() => {
    createAuditLogMock.mockClear();
    createNotificationsExceptMock.mockClear();
    addLeadCollaboratorMock.mockClear();
  });

  it("stamps via + decision_id on the AUDIT row (so the timeline can say 'Smart assignment'), not on the returned changes", async () => {
    await setFakeDb({ leads: LEAD, tenantUsers: ASHA });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(ownerAuth(), "lead-1", { assigned_to: "asha" }, { ...OPTS, systemActor: actor });
    expect(outcome.kind).toBe("ok");
    await new Promise((r) => setTimeout(r, 0));
    const audit = createAuditLogMock.mock.calls.map((c) => (c as unknown[])[0] as unknown as { changes: Record<string, { old: unknown; new: unknown }> }).find((a) => a.changes.assigned_to);
    expect(audit?.changes.via).toEqual({ old: null, new: "smart_assignment" });
    expect(audit?.changes.decision_id).toEqual({ old: null, new: "dec-9" });
    if (outcome.kind === "ok") {
      expect(outcome.changes.via).toBeUndefined();
      expect(outcome.previousValues.via).toBeUndefined();
    }
  });

  it("the assignee's notification reads 'Smart assignment assigned you <lead>' and the owner is not suppressed from it", async () => {
    await setFakeDb({ leads: LEAD, tenantUsers: ASHA });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    await applyLeadPatch(ownerAuth(), "lead-1", { assigned_to: "asha" }, { ...OPTS, systemActor: actor });
    await new Promise((r) => setTimeout(r, 0));
    const [except, notes] = createNotificationsExceptMock.mock.calls[0] as unknown as [string, Array<{ userId: string; message: string }>];
    expect(except).toBe("");
    expect(notes[0]).toMatchObject({ userId: "asha", message: "Smart assignment assigned you Sujan Rai" });
  });

  it("the owner is NOT added as a collaborator (only the new assignee is)", async () => {
    await setFakeDb({ leads: LEAD, tenantUsers: ASHA });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    await applyLeadPatch(ownerAuth(), "lead-1", { assigned_to: "asha" }, { ...OPTS, systemActor: actor });
    const added = addLeadCollaboratorMock.mock.calls.map((c) => (c as unknown[])[3]);
    expect(added).toContain("asha");
    expect(added).not.toContain("owner-1");
  });

  it("a normal human edit is unchanged: no via stamp, the actor is suppressed from their own notification", async () => {
    await setFakeDb({ leads: LEAD, tenantUsers: ASHA });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    await applyLeadPatch(ownerAuth(), "lead-1", { assigned_to: "asha" }, OPTS);
    await new Promise((r) => setTimeout(r, 0));
    const audit = createAuditLogMock.mock.calls.map((c) => (c as unknown[])[0] as unknown as { changes: Record<string, unknown> }).find((a) => a.changes.assigned_to);
    expect(audit?.changes.via).toBeUndefined();
    expect((createNotificationsExceptMock.mock.calls[0] as unknown[])[0]).toBe("owner-1");
  });
});

describe("applyLeadPatch — aiSuggested (Orca proposed it, the person ticked it)", () => {
  const LEAD = { id: "lead-1", pipeline_id: "pipe-1", assigned_to: null, branch_id: null, list_id: null, first_name: "Sujan", last_name: "Rai", email: null, ielts_score: null };
  const ownerAuth = () => fixtureAuth({ userId: "owner-1", email: "owner@x.com", role: "owner", permissions: { baseTier: "owner", leadScope: "all", canAssignLeads: true } as ResolvedPermissions });

  beforeEach(() => createAuditLogMock.mockClear());

  it("stamps ai_suggested on the AUDIT row only: the returned changes and undo's previousValues do not carry it", async () => {
    await setFakeDb({ leads: LEAD, tenantUsers: {} });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(ownerAuth(), "lead-1", { ielts_score: "6.5" }, { ...OPTS, aiSuggested: true });
    expect(outcome.kind).toBe("ok");
    await new Promise((r) => setTimeout(r, 0));
    const audit = createAuditLogMock.mock.calls.map((c) => (c as unknown[])[0] as unknown as { changes: Record<string, unknown> }).find((a) => a.changes.ielts_score);
    expect(audit?.changes.ai_suggested).toEqual({ old: null, new: true });
    if (outcome.kind === "ok") {
      expect(outcome.changes.ai_suggested).toBeUndefined();
      expect(outcome.previousValues.ai_suggested).toBeUndefined();
      expect(Object.keys(outcome.previousValues)).toEqual(["ielts_score"]);
    }
  });

  it("a normal edit has no ai_suggested stamp", async () => {
    await setFakeDb({ leads: LEAD, tenantUsers: {} });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    await applyLeadPatch(ownerAuth(), "lead-1", { ielts_score: "6.5" }, OPTS);
    await new Promise((r) => setTimeout(r, 0));
    const audit = createAuditLogMock.mock.calls.map((c) => (c as unknown[])[0] as unknown as { changes: Record<string, unknown> }).find((a) => a.changes.ielts_score);
    expect(audit?.changes.ai_suggested).toBeUndefined();
  });
});

// Client report (Manish / Admizz, Nov 2026): a lead's destinations were saved as "uk" / "nepal" while the tenant's
// catalog spells "UK" / "Nepal", so no picker matched. Saving a lead's destinations re-spells them in the catalog's
// spelling (lib/leads/destination-catalog.ts); a catalog problem must never block the save.
describe("applyLeadPatch — destinations are saved in the tenant's catalog spelling", () => {
  const ownerAuth = () => fixtureAuth({ role: "owner", permissions: { baseTier: "owner", leadScope: "all" } as ResolvedPermissions });
  const LEAD = { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: null };

  it("re-spells known destinations in the catalog's spelling (the Nepal-UK lead)", async () => {
    await setFakeDb({ leads: LEAD, countries: [{ name: "Nepal" }, { name: "UK" }, { name: "USA" }] });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(ownerAuth(), "lead-1", { destinations: ["uk", "nepal"] }, OPTS);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind !== "ok") return;
    expect(outcome.lead.destinations).toEqual(["UK", "Nepal"]);
  });

  it("keeps a destination the catalog doesn't know, and still drops decoration/duplicates", async () => {
    await setFakeDb({ leads: LEAD, countries: [{ name: "UK" }] });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(ownerAuth(), "lead-1", { destinations: ["🇬🇧 uk", "UK", "Narnia"] }, OPTS);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind !== "ok") return;
    expect(outcome.lead.destinations).toEqual(["UK", "Narnia"]);
  });

  it("a catalog that can't be read falls back to the old behaviour — the save still succeeds", async () => {
    await setFakeDb({ leads: LEAD }); // no countries table rows -> lookup yields nothing
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(ownerAuth(), "lead-1", { destinations: ["🇬🇧 uk"] }, OPTS);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind !== "ok") return;
    expect(outcome.lead.destinations).toEqual(["uk"]);
  });
});

describe("applyLeadPatch — editing the email checks for a duplicate", () => {
  const EMAIL_DB = {
    leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: null, email: "old@example.com" },
  };
  const owner = () => fixtureAuth({ role: "owner", permissions: { baseTier: "owner", leadScope: "all" } as ResolvedPermissions });

  it("a changed email asks for a duplicate check with the new email, for this company and lead, and the edit still succeeds", async () => {
    await setFakeDb(EMAIL_DB);
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(owner(), "lead-1", { email: "new@example.com" }, OPTS);
    expect(outcome.kind).toBe("ok");
    expect(suggestEmailDuplicatesMock).toHaveBeenCalledTimes(1);
    expect(suggestEmailDuplicatesMock).toHaveBeenCalledWith(expect.anything(), { tenantId: "tenant-1", leadId: "lead-1", email: "new@example.com" }, expect.any(Function));
  });

  it("an email saved unchanged does not run the check", async () => {
    await setFakeDb(EMAIL_DB);
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(owner(), "lead-1", { email: "old@example.com" }, OPTS);
    expect(outcome.kind).toBe("ok");
    expect(suggestEmailDuplicatesMock).not.toHaveBeenCalled();
  });

  it("an edit that does not touch the email does not run the check", async () => {
    await setFakeDb(EMAIL_DB);
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(owner(), "lead-1", { city: "Kathmandu" }, OPTS);
    expect(outcome.kind).toBe("ok");
    expect(suggestEmailDuplicatesMock).not.toHaveBeenCalled();
  });

  it("clearing the email does not run the check", async () => {
    await setFakeDb(EMAIL_DB);
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(owner(), "lead-1", { email: null }, OPTS);
    expect(outcome.kind).toBe("ok");
    expect(suggestEmailDuplicatesMock).not.toHaveBeenCalled();
  });
});

describe("applyLeadPatch — EDGEX-307 hidden values and front desk", () => {
  it.each(["phone", "email", "company_email", "guardian_phone", "guardian_email", "emergency_contact_phone"])("refuses a masked value in %s", async (field) => {
    await setFakeDb({ leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: "user-1", branch_id: null, list_id: null } });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    const outcome = await applyLeadPatch(fixtureAuth(), "lead-1", { [field]: field.includes("email") ? "sa•••@gmail.com" : "97•• ••• 276" }, OPTS);
    expect(outcome.kind).toBe("validation");
  });

  it.each([
    ["lead-executive", "ok"],
    ["counselor", "forbidden"],
  ])("after recording a visit, a %s with canAssignLeads assigning the unassigned lead is %s", async (positionSlug, kind) => {
    await setFakeDb({
      leads: { id: "lead-1", pipeline_id: "pipe-1", assigned_to: null, branch_id: null, list_id: null },
      tenantUsers: { "c-1": { user_id: "c-1", branch_id: "branch-1", role: "staff", positions: { slug: "counselor" } } },
      checkInNotes: 1,
    });
    const auth = fixtureAuth({ positionSlug, branchId: "branch-1", permissions: { leadScope: "own", canAssignLeads: true } as ResolvedPermissions });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    expect((await applyLeadPatch(auth, "lead-1", { assigned_to: "c-1" }, OPTS)).kind).toBe(kind);
  });
});

describe("applyLeadPatch — same Stage is not a move (EDGEX-310)", () => {
  const list = { id: "list-a", slug: "qualified", name: "Qualified", pipeline_id: "pipe-1", is_archive: false, sort_order: 10, access: { mode: "all" } };
  const row = { id: "lead-1", pipeline_id: "pipe-1", stage_id: "stage-mid", status: "mid", assigned_to: "old", branch_id: "b1", list_id: "list-a", lead_type: "lead" };
  const owner = () => fixtureAuth({ role: "owner", permissions: { baseTier: "owner", leadScope: "all", canAssignLeads: true } as ResolvedPermissions });
  async function run(body: Record<string, unknown>, newBranch: string) {
    const db = await setFakeDb({
      leads: row,
      leadLists: { "list-a": list },
      tenantUsers: {
        old: { user_id: "old", branch_id: "b1", role: "staff" },
        next: { user_id: "next", branch_id: newBranch, role: "staff" },
      },
    });
    getPipelineLandingStageMock.mockResolvedValue({ id: "stage-first", slug: "new-applicant" });
    const { applyLeadPatch } = await import("./apply-lead-patch");
    expect((await applyLeadPatch(owner(), "lead-1", body, OPTS)).kind).toBe("ok");
    return Object.assign({}, ...(db._updates.leads ?? [])) as Record<string, unknown>;
  }

  it("11a. naming the current list keeps the status", async () => {
    const written = await run({ list_id: "list-a", assigned_to: "next" }, "b1");
    expect(written).toMatchObject({ assigned_to: "next" });
    for (const col of ["status", "stage_id", "pipeline_id", "stage_changed_at", "lead_type"]) expect(written).not.toHaveProperty(col);
  });
  it.each([{}, { list_id: "list-a" }])("11b. reassigning to another branch still resets (%o)", async (extra) => {
    expect(await run({ assigned_to: "next", ...extra }, "b2")).toMatchObject({ stage_id: "stage-first", status: "new-applicant" });
  });
});
