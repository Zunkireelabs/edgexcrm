import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AuthContext } from "@/lib/api/auth";
import type { ResolvedPermissions } from "@/lib/api/permissions";
import type { LeadMembership } from "@/lib/leads/branch-membership";

const getLeadMembershipMock = vi.fn(async () => [] as LeadMembership);
const isLeadCollaboratorMock = vi.fn(async () => false);
const createAuditLogMock = vi.fn(async () => {});
const createNotificationsExceptMock = vi.fn(async () => {});

// The access gate is the real canViewLead (same rule as the lead page); its two
// lookups (lead_branches roster, lead_collaborators) are answered by these mocks.
function fakeScopedTable(table: string) {
  const b = {
    select: () => b,
    eq: () => b,
    maybeSingle: async () => ({ data: (await isLeadCollaboratorMock()) ? { lead_id: "lead-1" } : null, error: null }),
    then: (resolve: (v: { data: unknown; error: unknown }) => void) => {
      if (table !== "lead_branches") throw new Error(`unexpected scoped table ${table}`);
      void getLeadMembershipMock().then((data) => resolve({ data, error: null }));
    },
  };
  return b;
}
vi.mock("@/lib/supabase/scoped", () => ({
  scopedClient: async () => ({ from: fakeScopedTable }),
}));
// The @ list rule (branch ∪ assignees ∪ collaborators) is unit-tested in mentionable-users.test.ts.
const getMentionableUserIdsMock = vi.fn(async () => [] as string[]);
vi.mock("@/lib/leads/mentionable-users", () => ({ getMentionableUserIds: getMentionableUserIdsMock }));
vi.mock("@/lib/api/audit", () => ({
  createAuditLog: createAuditLogMock,
}));
vi.mock("@/lib/notifications", () => ({
  NotificationTypes: { NOTE_MENTION: "note.mention" },
  createNotificationsExcept: createNotificationsExceptMock,
}));
vi.mock("@/lib/logger", () => ({
  createRequestLogger: () => ({ info: vi.fn(), error: vi.fn() }),
}));

// ── Scripted fake supabase client ──────────────────────────────────────
interface FakeSupabaseOpts {
  lead: Record<string, unknown> | null;
  insertError?: { message: string } | null;
  authorMeta?: Record<string, unknown> | null;
}

function makeFakeSupabase(opts: FakeSupabaseOpts) {
  const insertedRows: Record<string, unknown>[] = [];

  function leadsBuilder() {
    const b = {
      select: () => b,
      eq: () => b,
      is: () => b,
      single: async () => ({ data: opts.lead, error: opts.lead ? null : { message: "not found" } }),
      update: () => b,
      then: (resolve: (v: { data: unknown; error: unknown }) => void) => {
        resolve({ data: null, error: null });
      },
    };
    return b;
  }

  function leadNotesBuilder() {
    let insertRow: Record<string, unknown> = {};
    const b = {
      insert: (row: Record<string, unknown>) => {
        insertRow = row;
        return b;
      },
      select: () => b,
      single: async () => {
        if (opts.insertError) return { data: null, error: opts.insertError };
        const note = { id: "note-1", ...insertRow };
        insertedRows.push(note);
        return { data: note, error: null };
      },
    };
    return b;
  }

  const db = {
    from: (table: string) => {
      if (table === "leads") return leadsBuilder();
      if (table === "lead_notes") return leadNotesBuilder();
      throw new Error(`unexpected table ${table}`);
    },
    auth: {
      admin: {
        getUserById: async () => ({ data: { user: { user_metadata: opts.authorMeta ?? {} } } }),
      },
    },
  };

  return { db, insertedRows };
}

vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: vi.fn(),
}));

async function withFakeDb(opts: FakeSupabaseOpts) {
  const { createServiceClient } = await import("@/lib/supabase/server");
  const { db, insertedRows } = makeFakeSupabase(opts);
  vi.mocked(createServiceClient).mockResolvedValue(db as never);
  return { insertedRows };
}

function fixtureAuth(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    userId: "user-1",
    email: "user1@example.com",
    tenantId: "tenant-1",
    role: "owner",
    industryId: "education_consultancy",
    positionId: null,
    positionSlug: null,
    branchId: null,
    branchMemberIds: [],
    plan: "free",
    entitlements: {} as AuthContext["entitlements"],
    ...overrides,
    permissions: { leadScope: "all", pipelineAccess: "all", ...overrides.permissions } as unknown as ResolvedPermissions,
  };
}

const OPTS = { requestId: "req-1" };

describe("createLeadNote", () => {
  beforeEach(() => {
    getLeadMembershipMock.mockReset().mockResolvedValue([]);
    isLeadCollaboratorMock.mockReset().mockResolvedValue(false);
    createAuditLogMock.mockReset();
    createNotificationsExceptMock.mockReset();
    getMentionableUserIdsMock.mockReset().mockResolvedValue([]);
  });

  it("not_found when the lead doesn't exist", async () => {
    await withFakeDb({ lead: null });
    const { createLeadNote } = await import("./create-lead-note");
    const outcome = await createLeadNote(fixtureAuth(), "lead-1", { content: "hi" }, OPTS);
    expect(outcome.kind).toBe("not_found");
  });

  it("own-scope non-assignee is blocked -> not_found (no existence oracle)", async () => {
    await withFakeDb({ lead: { id: "lead-1", assigned_to: "other-user", branch_id: null, tags: [] } });
    const auth = fixtureAuth({ permissions: { leadScope: "own" } as unknown as ResolvedPermissions });
    const { createLeadNote } = await import("./create-lead-note");
    const outcome = await createLeadNote(auth, "lead-1", { content: "hi" }, OPTS);
    expect(outcome.kind).toBe("not_found");
  });

  it("walk-in isOwnBranchContact exception allows an own-scope non-assignee", async () => {
    await withFakeDb({ lead: { id: "lead-1", assigned_to: null, branch_id: "branch-1", tags: ["other"] } });
    const auth = fixtureAuth({
      branchId: "branch-1",
      permissions: { leadScope: "own" } as unknown as ResolvedPermissions,
    });
    const { createLeadNote } = await import("./create-lead-note");
    const outcome = await createLeadNote(auth, "lead-1", { content: "walk-in note" }, OPTS);
    expect(outcome.kind).toBe("ok");
  });

  it("a lead collaborator (own-scope, not the assignee) is allowed", async () => {
    await withFakeDb({ lead: { id: "lead-1", assigned_to: "other-user", branch_id: null, tags: [] } });
    isLeadCollaboratorMock.mockResolvedValue(true);
    const auth = fixtureAuth({ permissions: { leadScope: "own" } as unknown as ResolvedPermissions });
    const { createLeadNote } = await import("./create-lead-note");
    const outcome = await createLeadNote(auth, "lead-1", { content: "collab note" }, OPTS);
    expect(outcome.kind).toBe("ok");
  });

  it("team-scope branch manager outside the lead's branch is denied -> not_found", async () => {
    await withFakeDb({ lead: { id: "lead-1", assigned_to: null, branch_id: "branch-B", tags: [] } });
    const auth = fixtureAuth({
      branchId: "branch-A",
      branchMemberIds: [],
      permissions: { leadScope: "team" } as unknown as ResolvedPermissions,
    });
    const { createLeadNote } = await import("./create-lead-note");
    const outcome = await createLeadNote(auth, "lead-1", { content: "hi" }, OPTS);
    expect(outcome.kind).toBe("not_found");
  });

  it("empty/whitespace content -> validation", async () => {
    await withFakeDb({ lead: { id: "lead-1", assigned_to: "user-1", branch_id: null, tags: [] } });
    const { createLeadNote } = await import("./create-lead-note");
    const outcome = await createLeadNote(fixtureAuth(), "lead-1", { content: "   " }, OPTS);
    expect(outcome).toEqual({ kind: "validation", errors: { content: ["Note content is required"] } });
  });

  it("createdVia defaults to 'human' and ai_tool_call_id to null when omitted", async () => {
    const { insertedRows } = await withFakeDb({
      lead: { id: "lead-1", assigned_to: "user-1", branch_id: null, tags: [] },
    });
    const { createLeadNote } = await import("./create-lead-note");
    const outcome = await createLeadNote(fixtureAuth(), "lead-1", { content: "hi" }, OPTS);
    expect(outcome.kind).toBe("ok");
    expect(insertedRows[0]).toMatchObject({ created_via: "human", ai_tool_call_id: null });
  });

  it("carries an explicit createdVia:'ai_assistant' + aiToolCallId through to the insert", async () => {
    const { insertedRows } = await withFakeDb({
      lead: { id: "lead-1", assigned_to: "user-1", branch_id: null, tags: [] },
    });
    const { createLeadNote } = await import("./create-lead-note");
    await createLeadNote(
      fixtureAuth(),
      "lead-1",
      { content: "ai note", createdVia: "ai_assistant", aiToolCallId: "tc-123" },
      OPTS,
    );
    expect(insertedRows[0]).toMatchObject({ created_via: "ai_assistant", ai_tool_call_id: "tc-123" });
  });

  it("mention notifications go only to people the @ list offers for this lead (getMentionableUserIds)", async () => {
    const lead = { id: "lead-1", assigned_to: "user-1", branch_id: "branch-1", first_name: "Aisha", last_name: "Khan", tags: [] };
    await withFakeDb({ lead });
    getMentionableUserIdsMock.mockResolvedValue(["good-user", "other-branch-collaborator"]);
    const { createLeadNote } = await import("./create-lead-note");
    const outcome = await createLeadNote(
      fixtureAuth(),
      "lead-1",
      { content: "hi", mentionedUserIds: ["good-user", "other-branch-collaborator", "not-on-the-list"] },
      OPTS,
    );
    expect(outcome.kind).toBe("ok");
    expect(getMentionableUserIdsMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: "lead-1", branch_id: "branch-1" }));
    expect(createNotificationsExceptMock).toHaveBeenCalledTimes(1);
    const [, notifications] = createNotificationsExceptMock.mock.calls[0] as unknown as [unknown, Array<Record<string, unknown>>];
    expect(notifications.map((n) => n.userId)).toEqual(["good-user", "other-branch-collaborator"]);
    expect(notifications[0]).toMatchObject({
      type: "note.mention",
      title: "user1@example.com mentioned you",
      message: 'on Aisha Khan: "hi"',
      link: "/leads/lead-1",
    });
  });

  it("noteSnippet: one line, ~80 chars, ellipsis only when cut", async () => {
    const { noteSnippet } = await import("./create-lead-note");
    expect(noteSnippet("  Call   back\n tomorrow  ")).toBe("Call back tomorrow");
    const long = "a".repeat(120);
    expect(noteSnippet(long)).toHaveLength(80);
    expect(noteSnippet(long).endsWith("…")).toBe(true);
    expect(noteSnippet("b".repeat(80))).toBe("b".repeat(80));
  });

  it("if the @ list lookup fails, the note is still saved and no one is notified", async () => {
    await withFakeDb({ lead: { id: "lead-1", assigned_to: "user-1", branch_id: "branch-1", tags: [] } });
    getMentionableUserIdsMock.mockRejectedValue(new Error("mentionable users lookup failed: boom"));
    const { createLeadNote } = await import("./create-lead-note");
    const outcome = await createLeadNote(fixtureAuth(), "lead-1", { content: "hi", mentionedUserIds: ["good-user"] }, OPTS);
    expect(outcome.kind).toBe("ok");
    expect(createNotificationsExceptMock).not.toHaveBeenCalled();
  });

  it("no mention notifications sent when mentionedUserIds is omitted", async () => {
    await withFakeDb({ lead: { id: "lead-1", assigned_to: "user-1", branch_id: null, tags: [] } });
    const { createLeadNote } = await import("./create-lead-note");
    await createLeadNote(fixtureAuth(), "lead-1", { content: "hi" }, OPTS);
    expect(createNotificationsExceptMock).not.toHaveBeenCalled();
  });

  it("db_error outcome carries the underlying error", async () => {
    await withFakeDb({
      lead: { id: "lead-1", assigned_to: "user-1", branch_id: null, tags: [] },
      insertError: { message: "boom" },
    });
    const { createLeadNote } = await import("./create-lead-note");
    const outcome = await createLeadNote(fixtureAuth(), "lead-1", { content: "hi" }, OPTS);
    expect(outcome).toEqual({ kind: "db_error", error: { message: "boom" } });
  });

  it("records the lead.note_added audit log on success", async () => {
    await withFakeDb({ lead: { id: "lead-1", assigned_to: "user-1", branch_id: null, tags: [] } });
    const { createLeadNote } = await import("./create-lead-note");
    await createLeadNote(fixtureAuth(), "lead-1", { content: "hi" }, OPTS);
    expect(createAuditLogMock).toHaveBeenCalledTimes(1);
    const [auditInput] = createAuditLogMock.mock.calls[0] as unknown[];
    expect(auditInput).toMatchObject({
      action: "lead.note_added",
      entityType: "lead",
      entityId: "lead-1",
    });
  });
});
