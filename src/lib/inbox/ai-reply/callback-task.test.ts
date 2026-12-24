import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
const { createServiceClient, createAuditLog, emitEvent, createNotificationsExcept } = vi.hoisted(() => ({
  createServiceClient: vi.fn(),
  createAuditLog: vi.fn().mockResolvedValue(undefined),
  emitEvent: vi.fn().mockResolvedValue("evt"),
  createNotificationsExcept: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient }));
vi.mock("@/lib/api/audit", () => ({ createAuditLog, emitEvent }));
vi.mock("@/lib/notifications", () => ({ NotificationTypes: { TASK_ASSIGNED: "task.assigned" }, createNotificationsExcept }));

import { CALLBACK_TASK_META_KEY, callbackTaskDescription, callbackTaskTitle, createCallbackTask, todayIn, updateCallbackTaskContact } from "./callback-task";

const NOW = Date.parse("2026-12-02T20:30:00Z"); // 02:15 on Dec 3 in Nepal, still Dec 2 in UTC

interface Rec { table: string; op: string; values?: Record<string, unknown>; filters: Array<[string, unknown]> }
function fakeDb(tables: Record<string, { row?: unknown; insertError?: string }>) {
  const log: Rec[] = [];
  const from = (table: string) => {
    const rec: Rec = { table, op: "select", filters: [] };
    log.push(rec);
    // EDGEX-307: the masking setting is off.
    const t = tables[table] ?? (table === "tenants" ? { row: { inbox_mask_contacts: false } } : {});
    const b: Record<string, unknown> = {};
    b.select = () => b;
    b.insert = (values: Record<string, unknown>) => ((rec.op = "insert"), (rec.values = values), b);
    b.update = (values: Record<string, unknown>) => ((rec.op = "update"), (rec.values = values), b);
    for (const m of ["eq", "neq"]) b[m] = (c: string, v: unknown) => (rec.filters.push([c, v]), b);
    b.maybeSingle = async () => ({ data: t.row ?? null, error: null });
    b.single = async () => (t.insertError ? { data: null, error: { message: t.insertError } } : { data: { id: "task-1" }, error: null });
    b.then = (resolve: (v: unknown) => void) => resolve({ data: null, error: null });
    return b;
  };
  return { db: { from }, log };
}
const conv = (over: Record<string, unknown> = {}) => ({ lead_id: null, contact_display_name: null, contact_phone: null, meta: {}, ...over });
const args = { tenantId: "t1", conversationId: "c1", channelMeta: {}, now: NOW };
const inserts = (log: Rec[]) => log.filter((l) => l.table === "tasks" && l.op === "insert");

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXT_PUBLIC_APP_URL = "https://crm.example.com/";
});

describe("callback task text (pure)", () => {
  it("title: the name, else the phone, else 'a website visitor'", () => {
    expect(callbackTaskTitle({ name: "Sneha", phone: "+9779800000000", email: null })).toBe("Call back Sneha (website chat)");
    expect(callbackTaskTitle({ name: " ", phone: "+9779800000000", email: null })).toBe("Call back +9779800000000 (website chat)");
    expect(callbackTaskTitle({ name: null, phone: null, email: null })).toBe("Call back a website visitor (website chat)");
  });
  it("description: who, how to reach them, the chat link; says when something is not shared yet", () => {
    const d = callbackTaskDescription({ name: "Sneha", phone: null, email: "s@example.com" }, "https://crm.example.com/inbox?conversation=c1");
    expect(d).toContain("Name: Sneha");
    expect(d).toContain("WhatsApp / phone: not shared yet");
    expect(d).toContain("Email: s@example.com");
    expect(d).toContain("Chat: https://crm.example.com/inbox?conversation=c1");
    expect(d).toContain("We'll call you back");
  });
  it("due 'today' is the date in the channel's time zone, not UTC", () => {
    expect(todayIn("Asia/Kathmandu", NOW)).toBe("2026-12-03");
    expect(todayIn("UTC", NOW)).toBe("2026-12-02");
  });
});

describe("createCallbackTask", () => {
  it("creates ONE high-priority task due today with the chat link, unassigned when there is no lead", async () => {
    const { db, log } = fakeDb({ conversations: { row: conv({ contact_display_name: "Sneha" }) } });
    createServiceClient.mockResolvedValue(db);
    expect(await createCallbackTask(args)).toEqual({ status: "created", taskId: "task-1", assigneeId: null });
    const [ins] = inserts(log);
    expect(ins.values).toMatchObject({
      tenant_id: "t1", title: "Call back Sneha (website chat)", priority: "high", status: "todo", due_date: "2026-12-03",
      lead_id: null, assignee_id: null, assigned_by_id: null, project_id: null, deal_id: null,
    });
    expect(String(ins.values!.description)).toContain("https://crm.example.com/inbox?conversation=c1");
  });
  it("remembers the task on the conversation (meta.callback_task_id) without losing the rest of the meta", async () => {
    const { db, log } = fakeDb({ conversations: { row: conv({ meta: { needs_human: { at: "x" } } }) } });
    createServiceClient.mockResolvedValue(db);
    await createCallbackTask(args);
    const upd = log.find((l) => l.table === "conversations" && l.op === "update")!;
    expect(upd.values).toEqual({ meta: { needs_human: { at: "x" }, [CALLBACK_TASK_META_KEY]: "task-1" } });
    expect(upd.filters).toEqual(expect.arrayContaining([["id", "c1"], ["tenant_id", "t1"]]));
  });
  it("is idempotent per hand-off: a conversation that already has a task gets no second one", async () => {
    const { db, log } = fakeDb({ conversations: { row: conv({ meta: { [CALLBACK_TASK_META_KEY]: "task-9" } }) } });
    createServiceClient.mockResolvedValue(db);
    expect(await createCallbackTask(args)).toEqual({ status: "exists", taskId: "task-9" });
    expect(inserts(log)).toHaveLength(0);
    expect(createAuditLog).not.toHaveBeenCalled();
  });
  it("assigns to the lead's owner, falls back to assigned_to, else nobody; the lead is looked up inside the tenant", async () => {
    for (const [lead, expected] of [
      [{ id: "L1", owner_id: "u-owner", assigned_to: "u-assigned" }, "u-owner"],
      [{ id: "L1", owner_id: null, assigned_to: "u-assigned" }, "u-assigned"],
      [{ id: "L1", owner_id: null, assigned_to: null }, null],
    ] as const) {
      const { db, log } = fakeDb({ conversations: { row: conv({ lead_id: "L1" }) }, leads: { row: { first_name: "Sita", last_name: "Rai", phone: "+9779811111111", email: null, ...lead } } });
      createServiceClient.mockResolvedValue(db);
      const r = await createCallbackTask(args);
      expect(r).toMatchObject({ status: "created", assigneeId: expected });
      expect(inserts(log)[0].values).toMatchObject({ lead_id: "L1", assignee_id: expected, title: "Call back Sita Rai (website chat)" });
      expect(log.find((l) => l.table === "leads")!.filters).toEqual(expect.arrayContaining([["tenant_id", "t1"]]));
    }
  });
  it("an assignee is told about the task; nobody is told when it is unassigned", async () => {
    const { db } = fakeDb({ conversations: { row: conv({ lead_id: "L1" }) }, leads: { row: { owner_id: "u-owner", assigned_to: null, first_name: "A", last_name: null, phone: null, email: null } } });
    createServiceClient.mockResolvedValue(db);
    await createCallbackTask(args);
    expect(createNotificationsExcept).toHaveBeenCalledWith(null, [expect.objectContaining({ userId: "u-owner", tenantId: "t1", link: "/tasks/task-1" })]);
    vi.clearAllMocks();
    const none = fakeDb({ conversations: { row: conv() } });
    createServiceClient.mockResolvedValue(none.db);
    await createCallbackTask(args);
    expect(createNotificationsExcept).not.toHaveBeenCalled();
  });
  it("a lead that does not exist in this tenant is ignored (no lead_id on the task)", async () => {
    const { db, log } = fakeDb({ conversations: { row: conv({ lead_id: "L-other-tenant" }) }, leads: {} });
    createServiceClient.mockResolvedValue(db);
    await createCallbackTask(args);
    expect(inserts(log)[0].values).toMatchObject({ lead_id: null, assignee_id: null });
  });
  it("is a system action: an audit-log entry with NO user, plus the task.created event", async () => {
    const { db } = fakeDb({ conversations: { row: conv() } });
    createServiceClient.mockResolvedValue(db);
    await createCallbackTask(args);
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ tenantId: "t1", userId: null, action: "task.created", entityType: "task", entityId: "task-1" }));
    expect(emitEvent).toHaveBeenCalledWith(expect.objectContaining({ tenantId: "t1", type: "task.created", entityId: "task-1" }));
  });
  it("a failure is tolerated: logged, 'failed', never thrown, and nothing is remembered", async () => {
    const { db, log } = fakeDb({ conversations: { row: conv() }, tasks: { insertError: "db down" } });
    createServiceClient.mockResolvedValue(db);
    expect(await createCallbackTask(args)).toEqual({ status: "failed" });
    expect(log.some((l) => l.table === "conversations" && l.op === "update")).toBe(false);
    expect(createAuditLog).not.toHaveBeenCalled();
    createServiceClient.mockRejectedValue(new Error("no client"));
    expect(await createCallbackTask(args)).toEqual({ status: "failed" });
    createServiceClient.mockResolvedValue(fakeDb({ conversations: {} }).db); // conversation not found
    expect(await createCallbackTask(args)).toEqual({ status: "failed" });
  });
});

describe("updateCallbackTaskContact: the phone arrives later", () => {
  it("rewrites the title and description of the existing task (inside the tenant, not a finished one)", async () => {
    const { db, log } = fakeDb({ conversations: { row: { meta: { [CALLBACK_TASK_META_KEY]: "task-1" } } } });
    createServiceClient.mockResolvedValue(db);
    expect(await updateCallbackTaskContact("t1", "c1", { name: null, phone: "+9779800000000", email: null })).toBe(true);
    const upd = log.find((l) => l.table === "tasks" && l.op === "update")!;
    expect(upd.values).toMatchObject({ title: "Call back +9779800000000 (website chat)" });
    expect(String(upd.values!.description)).toContain("WhatsApp / phone: +9779800000000");
    expect(upd.filters).toEqual(expect.arrayContaining([["id", "task-1"], ["tenant_id", "t1"], ["status", "done"]]));
  });
  it("does nothing when the chat has no callback task, and never throws", async () => {
    const { db, log } = fakeDb({ conversations: { row: { meta: {} } } });
    createServiceClient.mockResolvedValue(db);
    expect(await updateCallbackTaskContact("t1", "c1", { name: "A", phone: "+1", email: null })).toBe(false);
    expect(log.some((l) => l.table === "tasks")).toBe(false);
    createServiceClient.mockRejectedValue(new Error("boom"));
    expect(await updateCallbackTaskContact("t1", "c1", { name: "A", phone: "+1", email: null })).toBe(false);
  });
});
