import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
const { createServiceClient, processInboundEventsByIds, dispatchVisitorTurn, runProactiveHandoff } = vi.hoisted(() => ({
  createServiceClient: vi.fn(),
  processInboundEventsByIds: vi.fn(),
  dispatchVisitorTurn: vi.fn(),
  runProactiveHandoff: vi.fn(),
}));
vi.mock("./handoff", () => ({ runProactiveHandoff }));
vi.mock("./handoff-deps", () => ({ realHandoffDeps: () => ({ fake: "deps" }) }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient }));
vi.mock("@/lib/inbox/process-inbound", () => ({ processInboundEventsByIds }));
vi.mock("./dispatch", () => ({ dispatchVisitorTurn }));
vi.mock("./scheduler", () => ({ aiReplyPending: (id: string) => id === "pending-chat" }));

import {
  SWEEP_CAP,
  SWEEP_MAX_ATTEMPTS,
  selectHandoffsDue,
  selectStuckChats,
  selectStuckEvents,
  startAiReplySweeper,
  sweepOnce,
  turnOf,
  type ChatCandidate,
  type HandoffCandidate,
} from "./sweeper";

const NOW = Date.parse("2026-12-02T10:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const S = 1000;
const MIN = 60 * S;
const HOUR = 60 * MIN;

describe("selectStuckEvents: which unprocessed inbound events qualify", () => {
  it("only events 30 s to 24 h old, oldest first", () => {
    const events = [
      { id: "fresh", created_at: ago(10 * S) },
      { id: "edge-young", created_at: ago(29 * S) },
      { id: "just-old-enough", created_at: ago(30 * S) },
      { id: "hour", created_at: ago(HOUR) },
      { id: "day", created_at: ago(24 * HOUR) },
      { id: "almost-day", created_at: ago(24 * HOUR - 1000) },
      { id: "bad", created_at: "not a date" },
    ];
    expect(selectStuckEvents(events, NOW)).toEqual(["almost-day", "hour", "just-old-enough"]);
  });
  it("caps at 50 and keeps the oldest", () => {
    const events = Array.from({ length: 80 }, (_, i) => ({ id: `e${i}`, created_at: ago(40 * S + i * S) }));
    const ids = selectStuckEvents(events, NOW);
    expect(ids).toHaveLength(SWEEP_CAP);
    expect(ids[0]).toBe("e79");
  });
  it("is deterministic, so a second pass over the same rows picks the same ids (processing itself is idempotent)", () => {
    const events = [{ id: "a", created_at: ago(2 * MIN) }, { id: "b", created_at: ago(5 * MIN) }];
    expect(selectStuckEvents(events, NOW)).toEqual(selectStuckEvents(events, NOW));
  });
});

const chat = (over: Partial<Omit<ChatCandidate, "last">> & { last?: Partial<NonNullable<ChatCandidate["last"]>> | null } = {}): ChatCandidate => {
  const { last, ...rest } = over;
  return {
    id: "c1",
    tenant_id: "t1",
    provider: "chatwoot",
    status: "open",
    ai_autonomy: "autonomous",
    assignee_type: "unassigned",
    assigned_to_user_id: null,
    last: last === null ? null : { id: "m1", author_type: "customer", content_text: "hello", created_at: ago(2 * MIN), has_attachments: false, ...last },
    ...rest,
  };
};
const pick = (chats: ChatCandidate[], extra: Partial<Parameters<typeof selectStuckChats>[2]> = {}) =>
  selectStuckChats(chats, NOW, { isPending: () => false, ...extra }).map((c) => c.id);

describe("selectStuckChats: which waiting chats qualify", () => {
  it("an open, unowned website chat whose visitor message is 30 s to 30 min old", () => {
    expect(pick([chat({ id: "ok" })])).toEqual(["ok"]);
    expect(pick([chat({ id: "young", last: { created_at: ago(29 * S) } })])).toEqual([]);
    expect(pick([chat({ id: "edge", last: { created_at: ago(30 * S) } })])).toEqual(["edge"]);
    expect(pick([chat({ id: "old", last: { created_at: ago(30 * MIN) } })])).toEqual([]);
    expect(pick([chat({ id: "almost", last: { created_at: ago(30 * MIN - 1000) } })])).toEqual(["almost"]);
  });
  it("nothing sent after the visitor's message: a reply by the AI or a person (or anyone but the visitor) means no", () => {
    expect(pick([chat({ last: { author_type: "ai_agent" } })])).toEqual([]);
    expect(pick([chat({ last: { author_type: "human_agent" } })])).toEqual([]);
    expect(pick([chat({ last: null })])).toEqual([]);
  });
  it("not when a counselor owns it, it is closed, or it is not a website chat", () => {
    expect(pick([chat({ assignee_type: "human", assigned_to_user_id: "u1" })])).toEqual([]);
    expect(pick([chat({ status: "closed" })])).toEqual([]);
    expect(pick([chat({ provider: "whatsapp" })])).toEqual([]);
  });
  it("an 'unassigned human' (accepted by nobody yet) still counts as unowned", () => {
    expect(pick([chat({ assignee_type: "human", assigned_to_user_id: null })])).toEqual(["c1"]);
  });
  it("not when a reply for it is already waiting or running in this process", () => {
    expect(pick([chat({ id: "pending-chat" }), chat({ id: "free" })], { isPending: (id) => id === "pending-chat" })).toEqual(["free"]);
  });
  it("not once the sweeper has given up on that message", () => {
    expect(pick([chat({ id: "x" })], { isGivenUp: () => true })).toEqual([]);
  });
  it("oldest first, at most 50", () => {
    const chats = Array.from({ length: 70 }, (_, i) => chat({ id: `c${i}`, last: { created_at: ago(40 * S + i * 10 * S) } }));
    const ids = pick(chats);
    expect(ids).toHaveLength(50);
    expect(ids[0]).toBe("c69");
  });
});

describe("selectHandoffsDue: hand-offs nobody picked up for 2 minutes", () => {
  const chat = (id: string, handedMsAgo: number, over: Partial<HandoffCandidate> = {}, meta: Record<string, unknown> = {}): HandoffCandidate => ({
    id, tenant_id: "t1", assignee_type: "unassigned", assigned_to_user_id: null,
    meta: { needs_human: { at: ago(handedMsAgo), reason: "out_of_knowledge" }, ...meta }, ...over,
  });
  it("2 minutes to 30 minutes old, oldest first", () => {
    const rows = [chat("new", 60 * S), chat("edge", 2 * MIN), chat("old", 20 * MIN), chat("ancient", 40 * MIN)];
    expect(selectHandoffsDue(rows, NOW).map((c) => c.id)).toEqual(["old", "edge"]);
  });
  it("not when a counselor owns it, the AI already resumed after this hand-off, or the flag is missing or broken", () => {
    const rows = [
      chat("owned", 5 * MIN, { assignee_type: "human", assigned_to_user_id: "u1" }),
      chat("resumed", 5 * MIN, {}, { ai_resumed_at: ago(2 * MIN) }),
      chat("noflag", 5 * MIN, { meta: {} }),
      chat("badtime", 5 * MIN, { meta: { needs_human: { at: "nope" } } }),
      chat("ok", 5 * MIN),
    ];
    expect(selectHandoffsDue(rows, NOW).map((c) => c.id)).toEqual(["ok"]);
  });
  it("a NEWER hand-off after an earlier resume is due again", () => {
    expect(selectHandoffsDue([chat("again", 5 * MIN, {}, { ai_resumed_at: ago(20 * MIN) })], NOW).map((c) => c.id)).toEqual(["again"]);
  });
  it("at most 50", () => {
    expect(selectHandoffsDue(Array.from({ length: 80 }, (_, i) => chat(`c${i}`, 5 * MIN)), NOW)).toHaveLength(SWEEP_CAP);
  });
});

describe("turnOf", () => {
  it("a message with files and no words is attachment-only; with words it is a normal turn", () => {
    expect(turnOf(chat({ last: { content_text: null, has_attachments: true } })).attachmentOnly).toBe(true);
    expect(turnOf(chat({ last: { content_text: "   ", has_attachments: true } })).attachmentOnly).toBe(true);
    expect(turnOf(chat({ last: { content_text: "see my passport", has_attachments: true } })).attachmentOnly).toBe(false);
    expect(turnOf(chat()).attachmentOnly).toBe(false);
  });
  it("carries the facts dispatch needs", () => {
    expect(turnOf(chat({ ai_autonomy: "off" }))).toEqual({ tenantId: "t1", conversationId: "c1", provider: "chatwoot", aiAutonomy: "off", assigneeType: "unassigned", attachmentOnly: false });
  });
});

/** A tiny query builder: every call returns itself; awaiting it gives the rows registered for that table. */
function fakeDb(tables: Record<string, unknown[] | { error: string }>) {
  const log: Array<{ table: string; calls: Array<[string, unknown[]]> }> = [];
  const from = (table: string) => {
    const entry = { table, calls: [] as Array<[string, unknown[]]> };
    log.push(entry);
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "lt", "gt", "gte", "lte", "order", "limit"]) b[m] = (...a: unknown[]) => (entry.calls.push([m, a]), b);
    b.then = (resolve: (v: unknown) => void) => {
      const t = tables[table];
      resolve(t && !Array.isArray(t) ? { data: null, error: { message: t.error } } : { data: t ?? [], error: null });
    };
    return b;
  };
  return { db: { from }, log };
}

describe("sweepOnce", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    processInboundEventsByIds.mockResolvedValue({ processed: 0, skipped: 0, errors: 0 });
    dispatchVisitorTurn.mockReturnValue("ai");
    runProactiveHandoff.mockResolvedValue({ done: "not_handed_over" });
  });

  it("processes stuck inbound events by id and starts replies for waiting chats, with every query limited to the Admizz tenants", async () => {
    const { db, log } = fakeDb({
      tenants: [{ id: "t1" }],
      events: [{ id: "e1", created_at: ago(5 * MIN) }, { id: "e2", created_at: ago(5 * S) }],
      conversations: [{ id: "sweep-c1", tenant_id: "t1", provider: "chatwoot", status: "open", ai_autonomy: "autonomous", assignee_type: "unassigned", assigned_to_user_id: null }],
      messages: [{ id: "m1", conversation_id: "sweep-c1", tenant_id: "t1", author_type: "customer", content_text: "hello", created_at: ago(2 * MIN), attachments: [] }],
    });
    createServiceClient.mockResolvedValue(db);
    processInboundEventsByIds.mockResolvedValue({ processed: 1, skipped: 0, errors: 0 });

    const summary = await sweepOnce(NOW);

    expect(processInboundEventsByIds).toHaveBeenCalledWith(["e1"]);
    expect(dispatchVisitorTurn).toHaveBeenCalledWith(expect.objectContaining({ conversationId: "sweep-c1", tenantId: "t1", attachmentOnly: false }));
    expect(summary).toEqual({ eventsFound: 1, eventsProcessed: 1, chatsFound: 1, chatsStarted: 1, handoffsDue: 0, handoffsResumed: 0, errors: 0 });
    // every query beyond the tenant lookup is limited to those tenants
    for (const q of log.filter((l) => l.table !== "tenants")) expect(q.calls.some(([m, a]) => m === "in" && a[0] === "tenant_id")).toBe(true);
  });
  it("runs the proactive hand-off for chats whose hand-off is due, and counts the ones it resumed", async () => {
    const { db } = fakeDb({
      tenants: [{ id: "t1" }],
      conversations: [
        { id: "h1", tenant_id: "t1", provider: "chatwoot", status: "open", ai_autonomy: "off", assignee_type: "unassigned", assigned_to_user_id: null, meta: { needs_human: { at: ago(5 * MIN), reason: "out_of_knowledge" } } },
        { id: "h2", tenant_id: "t1", provider: "chatwoot", status: "open", ai_autonomy: "off", assignee_type: "unassigned", assigned_to_user_id: null, meta: { needs_human: { at: ago(30 * S), reason: "asked_for_person" } } },
      ],
    });
    createServiceClient.mockResolvedValue(db);
    runProactiveHandoff.mockResolvedValue({ done: "resumed" });
    const summary = await sweepOnce(NOW);
    expect(runProactiveHandoff).toHaveBeenCalledTimes(1);
    expect(runProactiveHandoff).toHaveBeenCalledWith({ tenantId: "t1", conversationId: "h1" }, { fake: "deps" }, NOW);
    expect(summary).toMatchObject({ handoffsDue: 1, handoffsResumed: 1, errors: 0 });
  });
  it("a failing hand-off step is counted and does not stop the pass", async () => {
    const { db } = fakeDb({
      tenants: [{ id: "t1" }],
      conversations: [{ id: "h1", tenant_id: "t1", provider: "chatwoot", status: "open", ai_autonomy: "off", assignee_type: "unassigned", assigned_to_user_id: null, meta: { needs_human: { at: ago(5 * MIN) } } }],
    });
    createServiceClient.mockResolvedValue(db);
    runProactiveHandoff.mockRejectedValue(new Error("boom"));
    const summary = await sweepOnce(NOW);
    expect(summary.errors).toBe(1);
  });

  it("a message whose newest line is a reply is left alone", async () => {
    const { db } = fakeDb({
      tenants: [{ id: "t1" }],
      conversations: [{ id: "sweep-c2", tenant_id: "t1", provider: "chatwoot", status: "open", ai_autonomy: "autonomous", assignee_type: "unassigned", assigned_to_user_id: null }],
      messages: [
        { id: "m2", conversation_id: "sweep-c2", tenant_id: "t1", author_type: "ai_agent", content_text: "answer", created_at: ago(1 * MIN), attachments: [] },
        { id: "m1", conversation_id: "sweep-c2", tenant_id: "t1", author_type: "customer", content_text: "hello", created_at: ago(2 * MIN), attachments: [] },
      ],
    });
    createServiceClient.mockResolvedValue(db);
    await sweepOnce(NOW);
    expect(dispatchVisitorTurn).not.toHaveBeenCalled();
  });
  it("a team-only system note after the visitor's message does not hide it", async () => {
    const { db } = fakeDb({
      tenants: [{ id: "t1" }],
      conversations: [{ id: "sweep-c3", tenant_id: "t1", provider: "chatwoot", status: "open", ai_autonomy: "off", assignee_type: "unassigned", assigned_to_user_id: null }],
      messages: [
        { id: "m3", conversation_id: "sweep-c3", tenant_id: "t1", author_type: "system", content_text: "note", created_at: ago(1 * MIN), attachments: [] },
        { id: "m1", conversation_id: "sweep-c3", tenant_id: "t1", author_type: "customer", content_text: null, created_at: ago(2 * MIN), attachments: [{ file_type: "image" }] },
      ],
    });
    createServiceClient.mockResolvedValue(db);
    await sweepOnce(NOW);
    expect(dispatchVisitorTurn).toHaveBeenCalledWith(expect.objectContaining({ conversationId: "sweep-c3", aiAutonomy: "off", attachmentOnly: true }));
  });
  it("gives up on a message after the maximum number of tries in this process (no endless retries)", async () => {
    const rows = {
      tenants: [{ id: "t1" }],
      conversations: [{ id: "sweep-c4", tenant_id: "t1", provider: "chatwoot", status: "open", ai_autonomy: "autonomous", assignee_type: "unassigned", assigned_to_user_id: null }],
      messages: [{ id: "m4", conversation_id: "sweep-c4", tenant_id: "t1", author_type: "customer", content_text: "hello", created_at: ago(2 * MIN), attachments: [] }],
    };
    for (let i = 0; i < SWEEP_MAX_ATTEMPTS + 2; i++) {
      createServiceClient.mockResolvedValue(fakeDb(rows).db);
      await sweepOnce(NOW);
    }
    expect(dispatchVisitorTurn).toHaveBeenCalledTimes(SWEEP_MAX_ATTEMPTS);
  });
  it("a database error never throws, and is counted", async () => {
    createServiceClient.mockResolvedValue(fakeDb({ tenants: { error: "db down" } }).db);
    const summary = await sweepOnce(NOW);
    expect(summary.errors).toBe(1);
    createServiceClient.mockRejectedValue(new Error("no client"));
    await expect(sweepOnce(NOW)).resolves.toMatchObject({ errors: 1 });
  });
  it("a failing step does not stop the other: events fail, waiting chats are still handled", async () => {
    const { db } = fakeDb({
      tenants: [{ id: "t1" }],
      events: { error: "events down" },
      conversations: [{ id: "sweep-c5", tenant_id: "t1", provider: "chatwoot", status: "open", ai_autonomy: "autonomous", assignee_type: "unassigned", assigned_to_user_id: null }],
      messages: [{ id: "m5", conversation_id: "sweep-c5", tenant_id: "t1", author_type: "customer", content_text: "hello", created_at: ago(2 * MIN), attachments: [] }],
    });
    createServiceClient.mockResolvedValue(db);
    const summary = await sweepOnce(NOW);
    expect(summary).toMatchObject({ chatsStarted: 1, errors: 1 });
  });
  it("does nothing when there is no Admizz tenant", async () => {
    createServiceClient.mockResolvedValue(fakeDb({ tenants: [] }).db);
    expect(await sweepOnce(NOW)).toEqual({ eventsFound: 0, eventsProcessed: 0, chatsFound: 0, chatsStarted: 0, handoffsDue: 0, handoffsResumed: 0, errors: 0 });
    expect(processInboundEventsByIds).not.toHaveBeenCalled();
  });
});

describe("startAiReplySweeper", () => {
  it("starts once per process (20 s after start, then every 60 s) and refuses a second start", () => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    (globalThis as unknown as { __edgexAiSweeper?: boolean }).__edgexAiSweeper = false;
    createServiceClient.mockResolvedValue(fakeDb({ tenants: [] }).db);
    expect(startAiReplySweeper()).toBe(true);
    expect(startAiReplySweeper()).toBe(false);
    vi.advanceTimersByTime(19_000);
    expect(createServiceClient).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(createServiceClient).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(createServiceClient).toHaveBeenCalledTimes(2);
    vi.clearAllTimers();
    vi.useRealTimers();
  });
});
