// EDGEX-280: Chatwoot's contact_updated makes the lead the moment the last detail is saved. Runs the real rule against an in-memory database.
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/leads/new-lead-side-effects", () => ({ runNewLeadSideEffects: vi.fn(), enterIntakeStage: vi.fn(async () => {}) }));
vi.mock("@/lib/leads/pipeline-resolution", () => ({ resolveLeadPipelineAndStage: vi.fn(async () => ({ ok: true, pipelineId: "pipe", stageId: "stage", statusSlug: "new" })) }));
vi.mock("@/lib/leads/destination-catalog", () => ({ canonicalizeDestinationsForTenant: vi.fn(async (_d: unknown, _t: string, c: string[]) => c) }));
vi.mock("@/lib/inbox/ai-reply/callback-task", () => ({ updateCallbackTaskContact: vi.fn(async () => {}) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { applyChatwootContactUpdate } from "./contact-updated";
import { parseChatwootContactUpdated } from "../adapters/chatwoot";

type Row = Record<string, unknown>;

/** Just enough of the Supabase query builder: eq / is / filter(match) / limit, select / insert / update, single / maybeSingle. */
function memoryDb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const rows = tables[table] ?? (tables[table] = []);
    const preds: ((r: Row) => boolean)[] = [];
    let op: "select" | "insert" | "update" = "select";
    let payload: Row = {};
    let max = Infinity;
    const run = () => {
      const hit = rows.filter((r) => preds.every((f) => f(r)));
      if (op === "insert") {
        const key = payload.idempotency_key;
        if (key && rows.some((r) => r.idempotency_key === key)) return { data: null, error: { code: "23505" }, list: [] as Row[] };
        const row = { id: `${table}-${rows.length + 1}`, ...payload };
        rows.push(row);
        return { data: row, error: null, list: [row] };
      }
      if (op === "update") for (const r of hit) Object.assign(r, payload);
      const list = hit.slice(0, max);
      return { data: list, error: null, list };
    };
    const chain: Record<string, unknown> = {
      eq: (c: string, v: unknown) => (preds.push((r) => r[c] === v), chain),
      is: (c: string, v: unknown) => (preds.push((r) => (r[c] ?? null) === v), chain),
      filter: (c: string, _o: string, re: string) => (preds.push((r) => typeof r[c] === "string" && new RegExp(re).test(r[c] as string)), chain),
      limit: (n: number) => ((max = n), chain),
      select: () => chain,
      insert: (p: Row) => ((op = "insert"), (payload = p), chain),
      update: (p: Row) => ((op = "update"), (payload = p), chain),
      single: async () => { const { data, error } = run(); return { data: Array.isArray(data) ? data[0] ?? null : data, error }; },
      maybeSingle: async () => { const { data, error } = run(); return { data: Array.isArray(data) ? data[0] ?? null : data, error }; },
      then: (res: (v: unknown) => unknown) => Promise.resolve(run()).then(res),
    };
    return chain;
  };
  return { from } as never;
}

const channel = { id: "ch1", tenant_id: "t1" };
const handle = "bold-fog-123"; // Chatwoot's generated visitor name
const world = () => ({
  conversations: [{ id: "conv1", tenant_id: "t1", channel_id: "ch1", external_contact_id: "77", lead_id: null, provider: "chatwoot", contact_display_name: handle, contact_phone: null, meta: {} }],
  leads: [] as Row[],
  lead_lists: [{ id: "list-new", tenant_id: "t1", is_intake: true }],
  branches: [{ id: "b1", tenant_id: "t1", is_default: true }],
  tenants: [{ id: "t1", industry_id: "education_consultancy" }],
});
const full = { accountId: "3", contactId: "77", name: "Asha Rai", email: null, phone: "+9779800000000", country: "UK" };

beforeEach(() => vi.clearAllMocks());

describe("applyChatwootContactUpdate", () => {
  it("name + country + phone saved → exactly one lead, linked to the chat; a repeat leaves it at one", async () => {
    const t = world();
    const db = memoryDb(t);
    await applyChatwootContactUpdate(db, channel, full);
    expect(t.leads).toHaveLength(1);
    expect(t.leads[0]).toMatchObject({ tenant_id: "t1", first_name: "Asha", last_name: "Rai", intake_source: "website", intake_medium: "chat", idempotency_key: "webchat-conv1", list_id: "list-new" });
    expect(t.conversations[0].lead_id).toBe(t.leads[0].id);

    await applyChatwootContactUpdate(db, channel, full); // Chatwoot sends it again
    expect(t.leads).toHaveLength(1);
  });

  it("missing country, or only a generated name, or no way to reach them → no lead yet", async () => {
    for (const patch of [{ country: null }, { name: null }, { phone: null }]) {
      const t = world();
      await applyChatwootContactUpdate(memoryDb(t), channel, { ...full, ...patch });
      expect(t.leads).toHaveLength(0);
      expect(t.conversations[0].lead_id).toBeNull();
    }
  });

  it("details arriving one update at a time make the lead only on the last one", async () => {
    const t = world();
    const db = memoryDb(t);
    await applyChatwootContactUpdate(db, channel, { ...full, phone: null, country: null });
    await applyChatwootContactUpdate(db, channel, { ...full, phone: null });
    expect(t.leads).toHaveLength(0);
    await applyChatwootContactUpdate(db, channel, full);
    expect(t.leads).toHaveLength(1);
  });

  it("links the lead this phone already belongs to instead of making a duplicate", async () => {
    const t = world();
    t.leads.push({ id: "old", tenant_id: "t1", phone: "+9779800000000", is_final: true, deleted_at: null });
    await applyChatwootContactUpdate(memoryDb(t), channel, full);
    expect(t.leads).toHaveLength(1);
    expect(t.conversations[0].lead_id).toBe("old");
  });

  it("EDGEX-297: a returning visitor's phone (sent as a custom attribute, so Chatwoot never merged them) links the lead that phone already has", async () => {
    const t = world();
    t.leads.push({ id: "old", tenant_id: "t1", phone: "+9779800000000", is_final: true, deleted_at: null });
    // The webhook exactly as Chatwoot now sends it: a NEW contact (id 77) with the details only in custom attributes.
    const update = parseChatwootContactUpdated({
      event: "contact_updated", id: 77, name: "Test Edgex280", email: null, phone_number: null,
      custom_attributes: { country: "UK", contact_phone: "+9779800000000" }, account: { id: 3 },
    })!;
    await applyChatwootContactUpdate(memoryDb(t), channel, update);
    expect(t.conversations[0]).toMatchObject({ contact_display_name: "Test Edgex280", lead_id: "old" }); // this chat, its own name, the existing lead
    expect(t.leads).toHaveLength(1); // no duplicate
  });

  it("never touches another tenant's or another channel's chat", async () => {
    const t = world();
    t.conversations.push({ id: "conv2", tenant_id: "t2", channel_id: "ch1", external_contact_id: "77", lead_id: null, provider: "chatwoot", contact_display_name: handle, contact_phone: null, meta: {} });
    await applyChatwootContactUpdate(memoryDb(t), channel, full);
    expect(t.conversations[1].contact_display_name).toBe(handle);
    expect(t.conversations[1].lead_id).toBeNull();
  });
});
