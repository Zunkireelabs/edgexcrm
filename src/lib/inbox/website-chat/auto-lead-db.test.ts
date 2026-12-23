// EDGEX-280: the database half of the website-chat auto lead, against a fake client (no database).
import { describe, it, expect, vi, beforeEach } from "vitest";

const membership = vi.hoisted(() => vi.fn());
const identity = vi.hoisted(() => vi.fn(async () => ({ match: "none", existingLead: null as { id: string } | null, phoneMatchLeadIds: [] as string[] })));
vi.mock("@/lib/leads/dedup", () => ({ normalizeEmail: (e: string | null) => e, resolveLeadIdentity: identity }));
vi.mock("@/lib/leads/branch-membership", () => ({ syncOriginMembership: membership }));
const sideEffects = vi.hoisted(() => ({ run: vi.fn(), enter: vi.fn() }));
vi.mock("@/lib/leads/new-lead-side-effects", () => ({ runNewLeadSideEffects: sideEffects.run, enterIntakeStage: sideEffects.enter }));
vi.mock("@/lib/leads/pipeline-resolution", () => ({ resolveLeadPipelineAndStage: vi.fn(async () => ({ ok: true, pipelineId: "pipe", stageId: "stage", statusSlug: "new" })) }));
vi.mock("@/lib/leads/destination-catalog", () => ({ canonicalizeDestinationsForTenant: vi.fn(async (_db: unknown, _t: string, c: string[]) => c) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { createChatLead, websiteChatLeadDeps } from "./auto-lead-db";
import { normalizePhoneForStorage } from "@/lib/phone-utils";

interface Call { table: string; op: string; filters: [string, unknown][]; payload?: unknown }

function fakeDb(results: { insert?: { data: unknown; error: unknown }; reselect?: unknown; link?: unknown }) {
  const calls: Call[] = [];
  const from = (table: string) => {
    const call: Call = { table, op: "select", filters: [] };
    calls.push(call);
    const chain: Record<string, unknown> = {};
    for (const m of ["eq", "is", "limit"]) chain[m] = (...a: unknown[]) => (call.filters.push([m, a]), chain);
    chain.select = () => chain;
    chain.insert = (payload: unknown) => ((call.op = "insert"), (call.payload = payload), chain);
    chain.update = (payload: unknown) => ((call.op = "update"), (call.payload = payload), chain);
    const finish = async () => {
      if (table === "lead_lists") return { data: { id: "list-new" } };
      if (table === "branches") return { data: { id: "branch-1" } };
      if (table === "tenants") return { data: { industry_id: "education_consultancy" } };
      if (table === "leads" && call.op === "insert") return results.insert ?? { data: { id: "lead-1" }, error: null };
      if (table === "leads") return { data: results.reselect ?? null };
      if (table === "conversations") return { data: results.link ?? null };
      return { data: null };
    };
    chain.single = finish;
    chain.maybeSingle = finish;
    return chain;
  };
  return { db: { from } as never, calls };
}

const fields = { first_name: "Asha", last_name: "Rai", phone: "+9779800000000", intake_source: "website", intake_medium: "chat", countries: ["UK"] };

beforeEach(() => vi.clearAllMocks());

describe("websiteChatLeadDeps.createLead", () => {
  it("inserts into the intake list with the chat's idempotency key, tenant-scoped, and runs the side effects once", async () => {
    const { db, calls } = fakeDb({});
    const id = await websiteChatLeadDeps(db, "t1", "conv-9", async () => null).createLead(fields);
    expect(id).toBe("lead-1");
    const insert = calls.find((c) => c.table === "leads" && c.op === "insert")!;
    expect(insert.payload).toMatchObject({
      tenant_id: "t1", list_id: "list-new", branch_id: "branch-1", pipeline_id: "pipe", stage_id: "stage",
      idempotency_key: "webchat-conv-9", destinations: ["UK"], intake_source: "website", intake_medium: "chat",
    });
    for (const t of ["lead_lists", "branches"]) expect(calls.find((c) => c.table === t)!.filters).toContainEqual(["eq", ["tenant_id", "t1"]]);
    expect(membership).toHaveBeenCalledWith(db, "t1", "lead-1", "branch-1", null);
    expect(sideEffects.enter).toHaveBeenCalledTimes(1);
    expect(sideEffects.run).toHaveBeenCalledTimes(1);
    expect(sideEffects.run.mock.calls[0][1]).toMatchObject({ tenantId: "t1", leadId: "lead-1", source: "Website / Chat", listId: "list-new", stageId: "stage" });
  });

  it("on a unique-key race returns the lead already there, scoped to the tenant and key, with NO side effects", async () => {
    const { db, calls } = fakeDb({ insert: { data: null, error: { code: "23505" } }, reselect: { id: "lead-existing" } });
    const id = await websiteChatLeadDeps(db, "t1", "conv-9", async () => null).createLead(fields);
    expect(id).toBe("lead-existing");
    const reselect = calls.filter((c) => c.table === "leads" && c.op === "select")[0];
    expect(reselect.filters).toContainEqual(["eq", ["tenant_id", "t1"]]);
    expect(reselect.filters).toContainEqual(["eq", ["idempotency_key", "webchat-conv-9"]]);
    expect(sideEffects.run).not.toHaveBeenCalled();
  });

  it("returns null on any other insert error", async () => {
    const { db } = fakeDb({ insert: { data: null, error: { code: "XX000" } } });
    expect(await websiteChatLeadDeps(db, "t1", "conv-9", async () => null).createLead(fields)).toBeNull();
    expect(sideEffects.run).not.toHaveBeenCalled();
  });

  it("still returns the lead when the side effects throw", async () => {
    sideEffects.run.mockImplementationOnce(() => { throw new Error("boom"); });
    const { db } = fakeDb({});
    expect(await websiteChatLeadDeps(db, "t1", "conv-9", async () => null).createLead(fields)).toBe("lead-1");
  });
});

describe("createChatLead: an email clash during the insert (manual and automatic)", () => {
  it("returns the existing lead, with no side effects", async () => {
    const { db } = fakeDb({ insert: { data: null, error: { code: "23505" } } }); // the key lookup finds nothing
    identity.mockResolvedValueOnce({ match: "email", existingLead: { id: "lead-by-email" }, phoneMatchLeadIds: [] });
    const made = await createChatLead(db, { tenantId: "t1", conversationId: "conv-9", provider: "chatwoot", key: "webchat-conv-9", fields: { ...fields, email: "a@b.com" }, tags: ["student"], actorId: "staff-1" });
    expect(made).toEqual({ id: "lead-by-email", created: false });
    expect(sideEffects.run).not.toHaveBeenCalled();
  });
});

describe("createLead: the phone", () => {
  it("is stored in the same form as POST /api/v1/leads", async () => {
    const { db, calls } = fakeDb({});
    await websiteChatLeadDeps(db, "t1", "conv-9", async () => null).createLead({ ...fields, phone: "9800000000" });
    expect(calls.find((c) => c.table === "leads" && c.op === "insert")!.payload).toMatchObject({ phone: normalizePhoneForStorage("9800000000") });
  });
});

describe("websiteChatLeadDeps.linkConversation", () => {
  it("updates only a chat of this tenant that has no lead yet, and reports whether it changed", async () => {
    const won = fakeDb({ link: { id: "conv-9" } });
    expect(await websiteChatLeadDeps(won.db, "t1", "conv-9", async () => null).linkConversation("lead-1")).toBe(true);
    const upd = won.calls.find((c) => c.table === "conversations")!;
    expect(upd.payload).toEqual({ lead_id: "lead-1" });
    expect(upd.filters).toEqual(expect.arrayContaining([["eq", ["id", "conv-9"]], ["eq", ["tenant_id", "t1"]], ["is", ["lead_id", null]]]));
    const lost = fakeDb({ link: null });
    expect(await websiteChatLeadDeps(lost.db, "t1", "conv-9", async () => null).linkConversation("lead-1")).toBe(false);
  });
});
