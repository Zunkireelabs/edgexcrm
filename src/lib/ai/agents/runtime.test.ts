import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AgentAuthContext } from "@/lib/ai/agent-auth";
import type { AgentDefinition } from "./types";
import type { ResolvedPermissions } from "@/lib/api/permissions";

const isAgentsEnabledForTenantMock = vi.fn();
const checkAgentDailyBudgetMock = vi.fn();
const getRegisteredToolsMock = vi.fn();
const toAiSdkToolsMock = vi.fn();
const buildDraftToolsMock = vi.fn();
const buildPolicyEnforcedWriteToolsMock = vi.fn();
const generateTextMock = vi.fn();
const modelMock = vi.fn();
const startTraceMock = vi.fn();
const scoreRunMock = vi.fn();
const scopedClientMock = vi.fn();

vi.mock("@/lib/ai/flag", () => ({ isAgentsEnabledForTenant: isAgentsEnabledForTenantMock }));
vi.mock("@/lib/ai/budget", () => ({ checkAgentDailyBudget: checkAgentDailyBudgetMock }));
vi.mock("@/lib/ai/tools/packs", () => ({}));
vi.mock("@/lib/ai/agents/packs", () => ({}));
vi.mock("@/lib/ai/tools/registry", () => ({ getRegisteredTools: getRegisteredToolsMock }));
vi.mock("@/lib/ai/tools/adapter", () => ({ toAiSdkTools: toAiSdkToolsMock }));
vi.mock("./draft-tools", () => ({ buildDraftTools: buildDraftToolsMock }));
vi.mock("./write-executor", () => ({ buildPolicyEnforcedWriteTools: buildPolicyEnforcedWriteToolsMock }));
vi.mock("ai", () => ({ generateText: generateTextMock, stepCountIs: (n: number) => n }));
vi.mock("@/lib/ai/provider", () => ({
  model: modelMock,
  aiRequestProviderOptions: () => ({ openai: { store: false } }),
}));
vi.mock("@/lib/ai/models", () => ({
  MODELS: { openai: { agent: "gpt-4o-mini", fast: "gpt-4o-mini" }, anthropic: { agent: "claude-sonnet-5", fast: "claude-haiku-4-5" } },
  ACTIVE_PROVIDER: "openai",
}));
vi.mock("@/lib/ai/telemetry", () => ({ startTrace: startTraceMock, scoreRun: scoreRunMock }));
vi.mock("@/lib/supabase/scoped", () => ({ scopedClient: scopedClientMock }));

interface FakeDbHandle {
  db: unknown;
  inserts: Array<{ table: string; row: unknown }>;
  updates: Array<{ table: string; row: unknown }>;
}

function fakeDb(opts: { identityStatus?: string | null; runInsertError?: { message: string }; outputCount?: number } = {}): FakeDbHandle {
  const inserts: Array<{ table: string; row: unknown }> = [];
  const updates: Array<{ table: string; row: unknown }> = [];

  function chainFor(table: string) {
    return {
      select: (cols?: unknown, selectOpts?: { count?: string; head?: boolean }) => ({
        eq: () => {
          // agent_outputs count query (output_produced scoring)
          if (table === "agent_outputs" && selectOpts?.count === "exact") {
            return Promise.resolve({ count: opts.outputCount ?? 0 });
          }
          return {
            maybeSingle: () => {
              if (table !== "agent_identities") return Promise.resolve({ data: null });
              if (opts.identityStatus === null) return Promise.resolve({ data: null });
              return Promise.resolve({ data: { status: opts.identityStatus ?? "active" } });
            },
          };
        },
      }),
      insert: (row: unknown) => {
        inserts.push({ table, row });
        if (table === "agent_runs") {
          return {
            select: () => ({
              single: () =>
                opts.runInsertError
                  ? Promise.resolve({ data: null, error: opts.runInsertError })
                  : Promise.resolve({ data: { id: "run-123" }, error: null }),
            }),
          };
        }
        return Promise.resolve({ error: null });
      },
      update: (row: unknown) => {
        updates.push({ table, row });
        return { eq: () => Promise.resolve({ error: null }) };
      },
    };
  }

  const db = {
    from: (table: string) => chainFor(table),
    fromGlobal: () => {
      throw new Error("not used in this suite");
    },
    raw: () => {
      throw new Error("not used in this suite");
    },
  };
  return { db, inserts, updates };
}

function permissions(overrides: Partial<ResolvedPermissions> = {}): ResolvedPermissions {
  return {
    baseTier: "member",
    allowedNavKeys: null,
    pipelineAccess: "all",
    listAccess: "all",
    leadScope: "all",
    sharedPoolListIds: new Set(),
    canAssignLeads: false,
    canEditLeads: false,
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
    ...overrides,
  };
}

function agentAuth(overrides: Partial<AgentAuthContext> = {}): AgentAuthContext {
  return {
    actorType: "agent",
    agentId: "agent-1",
    tenantId: "tenant-1",
    industryId: "it_agency",
    positionId: "pos-1",
    permissions: permissions(),
    role: "agent",
    ...overrides,
  };
}

const LEAD_TRIAGE_DEF: AgentDefinition = {
  key: "lead-triage",
  name: "Lead Triage",
  description: "test",
  triggers: [{ event: "crm/lead.created" }],
  toolIds: ["get_lead", "search_leads", "propose_score", "propose_task"],
  outputKinds: ["score_suggestion", "task_suggestion"],
  maxSteps: 8,
  systemPrompt: () => "system prompt",
};

const TRIGGER = { event: "crm/lead.created", subjectType: "lead", subjectId: "lead-1" };

beforeEach(() => {
  vi.clearAllMocks();
  isAgentsEnabledForTenantMock.mockResolvedValue(true);
  checkAgentDailyBudgetMock.mockResolvedValue({ overBudget: false, usedToday: 0, limit: 100_000 });
  getRegisteredToolsMock.mockReturnValue([]);
  toAiSdkToolsMock.mockReturnValue({});
  buildDraftToolsMock.mockReturnValue({});
  buildPolicyEnforcedWriteToolsMock.mockReturnValue({});
  modelMock.mockReturnValue({ modelId: "fake" });
  startTraceMock.mockReturnValue({ span: vi.fn(), end: vi.fn() });
  generateTextMock.mockResolvedValue({ usage: { inputTokens: 10, outputTokens: 20 }, steps: [{}] });
});

describe("runAgent — guards", () => {
  it("skips with no agent_runs row when agents are disabled for the tenant", async () => {
    isAgentsEnabledForTenantMock.mockResolvedValue(false);
    const { db, inserts } = fakeDb();
    scopedClientMock.mockResolvedValue(db);
    const { runAgent } = await import("./runtime");

    const result = await runAgent(LEAD_TRIAGE_DEF, agentAuth(), TRIGGER);

    expect(result).toEqual({ status: "skipped", reason: "agents disabled for this tenant" });
    expect(inserts).toHaveLength(0);
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("skips with no agent_runs row when the agent identity is paused", async () => {
    const { db, inserts } = fakeDb({ identityStatus: "paused" });
    scopedClientMock.mockResolvedValue(db);
    const { runAgent } = await import("./runtime");

    const result = await runAgent(LEAD_TRIAGE_DEF, agentAuth(), TRIGGER);

    expect(result).toEqual({ status: "skipped", reason: "agent identity missing or paused" });
    expect(inserts).toHaveLength(0);
  });

  it("skips when the agent identity row can't be found", async () => {
    const { db } = fakeDb({ identityStatus: null });
    scopedClientMock.mockResolvedValue(db);
    const { runAgent } = await import("./runtime");

    const result = await runAgent(LEAD_TRIAGE_DEF, agentAuth(), TRIGGER);

    expect(result.status).toBe("skipped");
  });

  it("records a cancelled agent_runs row and never calls generateText when the daily budget is exhausted", async () => {
    checkAgentDailyBudgetMock.mockResolvedValue({ overBudget: true, usedToday: 999_999, limit: 100_000 });
    const { db, inserts } = fakeDb();
    scopedClientMock.mockResolvedValue(db);
    const { runAgent } = await import("./runtime");

    const result = await runAgent(LEAD_TRIAGE_DEF, agentAuth(), TRIGGER);

    expect(result).toEqual({ status: "cancelled", runId: "run-123", reason: "daily agent budget exhausted" });
    expect(generateTextMock).not.toHaveBeenCalled();
    const runInsert = inserts.find((i) => i.table === "agent_runs");
    expect(runInsert?.row).toMatchObject({ status: "cancelled" });
  });

});

describe("runAgent — 5.4a: registry scope:\"write\" tools are policy-enforced, not thrown on", () => {
  const READ_TOOL = { id: "get_lead", scope: "read", description: "x", inputSchema: {}, execute: vi.fn() };
  const WRITE_TOOL = { id: "update_lead_stage", scope: "write", description: "x", inputSchema: {}, execute: vi.fn() };

  const WRITE_DEF: AgentDefinition = {
    ...LEAD_TRIAGE_DEF,
    toolIds: ["get_lead", "update_lead_stage"],
  };

  it("no longer throws — a definition declaring a write-scope tool completes normally", async () => {
    getRegisteredToolsMock.mockReturnValue([READ_TOOL, WRITE_TOOL]);
    const { db } = fakeDb();
    scopedClientMock.mockResolvedValue(db);
    const { runAgent } = await import("./runtime");

    const result = await runAgent(WRITE_DEF, agentAuth(), TRIGGER);

    expect(result).toEqual({ status: "completed", runId: "run-123" });
  });

  it("routes only the read tool through the shared adapter — the write tool is excluded from toAiSdkTools", async () => {
    getRegisteredToolsMock.mockReturnValue([READ_TOOL, WRITE_TOOL]);
    const { db } = fakeDb();
    scopedClientMock.mockResolvedValue(db);
    const { runAgent } = await import("./runtime");

    await runAgent(WRITE_DEF, agentAuth(), TRIGGER);

    const passedToolset = toAiSdkToolsMock.mock.calls[0][0] as Array<{ id: string }>;
    expect(passedToolset.map((t) => t.id)).toEqual(["get_lead"]);
  });

  it("passes the trigger's subjectType/subjectId into the read-tool context (6.3 self-exclusion)", async () => {
    getRegisteredToolsMock.mockReturnValue([READ_TOOL, WRITE_TOOL]);
    const { db } = fakeDb();
    scopedClientMock.mockResolvedValue(db);
    const { runAgent } = await import("./runtime");

    await runAgent(WRITE_DEF, agentAuth(), TRIGGER);

    const passedCtx = toAiSdkToolsMock.mock.calls[0][1] as { subjectType: string | null; subjectId: string | null };
    expect(passedCtx).toMatchObject({ subjectType: "lead", subjectId: "lead-1" });
  });

  it("hands the write tool (and only the write tool) to the policy-enforced wrapper, with run/agent/tenant context", async () => {
    getRegisteredToolsMock.mockReturnValue([READ_TOOL, WRITE_TOOL]);
    const { db } = fakeDb();
    scopedClientMock.mockResolvedValue(db);
    const { runAgent } = await import("./runtime");

    await runAgent(WRITE_DEF, agentAuth(), TRIGGER);

    expect(buildPolicyEnforcedWriteToolsMock).toHaveBeenCalledTimes(1);
    const [passedWriteTools, params] = buildPolicyEnforcedWriteToolsMock.mock.calls[0];
    expect((passedWriteTools as Array<{ id: string }>).map((t) => t.id)).toEqual(["update_lead_stage"]);
    expect(params).toMatchObject({
      tenantId: "tenant-1",
      agentId: "agent-1",
      runId: "run-123",
      subjectType: "lead",
      subjectId: "lead-1",
    });
  });

  it("merges the policy-enforced wrapper's tools into the model's toolset", async () => {
    getRegisteredToolsMock.mockReturnValue([READ_TOOL, WRITE_TOOL]);
    const wrappedExecute = vi.fn();
    buildPolicyEnforcedWriteToolsMock.mockReturnValue({ update_lead_stage: { execute: wrappedExecute } });
    const { db } = fakeDb();
    scopedClientMock.mockResolvedValue(db);
    const { runAgent } = await import("./runtime");

    await runAgent(WRITE_DEF, agentAuth(), TRIGGER);

    const callArgs = generateTextMock.mock.calls[0][0];
    expect(callArgs.providerOptions).toEqual({ openai: { store: false } });
    expect(callArgs.tools.update_lead_stage).toMatchObject({ execute: wrappedExecute });
    // The underlying registered tool's own execute() is never called directly by runAgent —
    // only the wrapper's replacement reaches the model.
    expect(WRITE_TOOL.execute).not.toHaveBeenCalled();
  });
});

describe("runAgent — happy path and failure recording", () => {
  it("completes: agent_runs -> completed, an ai_usage_events row with surface 'background_agent'", async () => {
    const { db, inserts, updates } = fakeDb();
    scopedClientMock.mockResolvedValue(db);
    const { runAgent } = await import("./runtime");

    const result = await runAgent(LEAD_TRIAGE_DEF, agentAuth(), TRIGGER);

    expect(result).toEqual({ status: "completed", runId: "run-123" });
    const runUpdate = updates.find((u) => u.table === "agent_runs");
    expect(runUpdate?.row).toMatchObject({ status: "completed" });
    const usageInsert = inserts.find((i) => i.table === "ai_usage_events");
    expect(usageInsert?.row).toMatchObject({ surface: "background_agent", run_id: "run-123" });
  });

  it("marks the run 'failed' and returns status failed when generateText throws", async () => {
    generateTextMock.mockRejectedValue(new Error("model exploded"));
    const { db, updates } = fakeDb();
    scopedClientMock.mockResolvedValue(db);
    const { runAgent } = await import("./runtime");

    const result = await runAgent(LEAD_TRIAGE_DEF, agentAuth(), TRIGGER);

    expect(result).toMatchObject({ status: "failed", runId: "run-123" });
    const runUpdate = updates.find((u) => u.table === "agent_runs");
    expect(runUpdate?.row).toMatchObject({ status: "failed" });
  });
});

describe("runAgent — draft tools are filtered by def.toolIds", () => {
  // buildDraftTools always hands back every draft tool regardless of the run's
  // subject — runAgent (not draft-tools.ts) is responsible for narrowing to
  // what this agent declared.
  const ALL_DRAFT_TOOLS = { propose_score: {}, propose_task: {}, propose_email: {}, propose_digest: {} };

  it("only includes the draft tools declared in def.toolIds — an agent that omits propose_email never gets it", async () => {
    buildDraftToolsMock.mockReturnValue(ALL_DRAFT_TOOLS);
    const { db } = fakeDb();
    scopedClientMock.mockResolvedValue(db);
    const { runAgent } = await import("./runtime");

    await runAgent(LEAD_TRIAGE_DEF, agentAuth(), TRIGGER);

    const callArgs = generateTextMock.mock.calls[0][0];
    expect(callArgs.tools).toHaveProperty("propose_score");
    expect(callArgs.tools).toHaveProperty("propose_task");
    expect(callArgs.tools).not.toHaveProperty("propose_email");
    expect(callArgs.tools).not.toHaveProperty("propose_digest");
  });

  it("a subject-less digest agent gets propose_digest but not propose_score/propose_email", async () => {
    buildDraftToolsMock.mockReturnValue(ALL_DRAFT_TOOLS);
    const { db } = fakeDb();
    scopedClientMock.mockResolvedValue(db);
    const { runAgent } = await import("./runtime");

    const digestDef: AgentDefinition = {
      key: "daily-digest",
      name: "Daily Digest",
      description: "test",
      triggers: [{ cron: "0 2 * * *" }],
      toolIds: ["pipeline_summary", "search_leads", "propose_digest"],
      outputKinds: ["daily_digest"],
      maxSteps: 6,
      systemPrompt: () => "system prompt",
    };

    await runAgent(digestDef, agentAuth(), { event: "cron/daily-digest", subjectType: null, subjectId: null });

    const callArgs = generateTextMock.mock.calls[0][0];
    expect(callArgs.tools).toHaveProperty("propose_digest");
    expect(callArgs.tools).not.toHaveProperty("propose_score");
    expect(callArgs.tools).not.toHaveProperty("propose_task");
    expect(callArgs.tools).not.toHaveProperty("propose_email");
  });
});

describe("runAgent — output_produced eval baseline scoring", () => {
  it("scores output_produced=1 when the run has agent_outputs rows", async () => {
    const { db } = fakeDb({ outputCount: 1 });
    scopedClientMock.mockResolvedValue(db);
    const { runAgent } = await import("./runtime");

    await runAgent(LEAD_TRIAGE_DEF, agentAuth(), TRIGGER);

    expect(scoreRunMock).toHaveBeenCalledWith("run-123", "output_produced", 1);
  });

  it("scores output_produced=0 when the run has no agent_outputs rows", async () => {
    const { db } = fakeDb({ outputCount: 0 });
    scopedClientMock.mockResolvedValue(db);
    const { runAgent } = await import("./runtime");

    await runAgent(LEAD_TRIAGE_DEF, agentAuth(), TRIGGER);

    expect(scoreRunMock).toHaveBeenCalledWith("run-123", "output_produced", 0);
  });

  it("does NOT emit output_produced on the failed path — scoreRunMock never called with that name", async () => {
    generateTextMock.mockRejectedValue(new Error("model exploded"));
    const { db } = fakeDb({ outputCount: 1 });
    scopedClientMock.mockResolvedValue(db);
    const { runAgent } = await import("./runtime");

    const result = await runAgent(LEAD_TRIAGE_DEF, agentAuth(), TRIGGER);

    expect(result.status).toBe("failed");
    // scoreRun must never have been called with "output_produced" on the failed path
    const outputProducedCalls = scoreRunMock.mock.calls.filter((c: unknown[]) => c[1] === "output_produced");
    expect(outputProducedCalls).toHaveLength(0);
  });
});

describe("runAgent — buildRunTools (EDGEX-109 P4a): a definition's own run-scoped tools", () => {
  const RUN_TOOL = { description: "run-scoped", execute: vi.fn() };
  const buildRunTools = vi.fn();
  const OWN_TOOLS_DEF: AgentDefinition = { ...LEAD_TRIAGE_DEF, key: "process-improver", toolIds: [], buildRunTools };

  beforeEach(() => {
    buildRunTools.mockReset();
    buildRunTools.mockReturnValue({ process_read: RUN_TOOL });
  });

  it("merges them into the run's tools, built once per run with that run's id, trigger and the agent's own db/auth", async () => {
    const { db } = fakeDb();
    scopedClientMock.mockResolvedValue(db);
    const { runAgent } = await import("./runtime");

    const auth = agentAuth({ tenantId: "tenant-9" });
    await runAgent(OWN_TOOLS_DEF, auth, { event: "cron/process-improver", subjectType: "process", subjectId: "proc-1" });

    expect(buildRunTools).toHaveBeenCalledTimes(1);
    const ctx = buildRunTools.mock.calls[0][0];
    expect(ctx).toMatchObject({ runId: "run-123", trigger: { event: "cron/process-improver", subjectType: "process", subjectId: "proc-1" }, db });
    expect(ctx.agentAuth.tenantId).toBe("tenant-9");
    expect(Object.keys(generateTextMock.mock.calls[0][0].tools)).toContain("process_read");
  });

  it("is never built when the kill switch, a paused identity or the budget stops the run (no run, no tools, no model call)", async () => {
    const { runAgent } = await import("./runtime");

    isAgentsEnabledForTenantMock.mockResolvedValue(false);
    scopedClientMock.mockResolvedValue(fakeDb().db);
    expect((await runAgent(OWN_TOOLS_DEF, agentAuth(), TRIGGER)).status).toBe("skipped");

    isAgentsEnabledForTenantMock.mockResolvedValue(true);
    scopedClientMock.mockResolvedValue(fakeDb({ identityStatus: "paused" }).db);
    expect((await runAgent(OWN_TOOLS_DEF, agentAuth(), TRIGGER)).status).toBe("skipped");

    checkAgentDailyBudgetMock.mockResolvedValue({ overBudget: true, usedToday: 999_999, limit: 100_000 });
    scopedClientMock.mockResolvedValue(fakeDb().db);
    expect((await runAgent(OWN_TOOLS_DEF, agentAuth(), TRIGGER)).status).toBe("cancelled");

    expect(buildRunTools).not.toHaveBeenCalled();
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("an agent without buildRunTools is unchanged", async () => {
    scopedClientMock.mockResolvedValue(fakeDb().db);
    const { runAgent } = await import("./runtime");
    await runAgent(LEAD_TRIAGE_DEF, agentAuth(), TRIGGER);
    expect(Object.keys(generateTextMock.mock.calls[0][0].tools)).toEqual([]);
  });
});
