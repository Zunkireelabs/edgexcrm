// @vitest-environment node
// EDGEX-307 Part B: Home chat cards, alerts, Orca's read and call-back tasks, masking off and on. In-memory database.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";

const state = vi.hoisted(() => ({ db: null as unknown, alerts: [] as { userId: string; message: string }[] }));

vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => state.db, createClient: async () => state.db }));
vi.mock("@/lib/api/audit", () => ({ createAuditLog: vi.fn(async () => {}), emitEvent: vi.fn(async () => null) }));
vi.mock("@/lib/notifications", async (orig) => ({
  ...(await orig<typeof import("@/lib/notifications")>()),
  createNotificationsExcept: vi.fn(async (_actor: unknown, list: { userId: string; message: string }[]) => void state.alerts.push(...list)),
  getTenantAdminRecipients: vi.fn(async () => ["owner-1", "admin-1"]),
}));

import { createCallbackTask, refreshCallbackTasks, updateCallbackTaskContact } from "./ai-reply/callback-task";
import { alertContactName, maskAlerts, maskTaskLeadNames } from "./contact-privacy";
import { applyChatwootContactUpdate } from "./website-chat/contact-updated";
import { getMyInboxSnapshot } from "@/lib/supabase/queries";
import { loadMyConversations } from "@/industries/education-consultancy/features/home/server/load-home";
import { loadStoredRead } from "@/industries/education-consultancy/features/home/server/stored-read";
import { unassignedCallbacksRow } from "@/industries/education-consultancy/features/home/lib/needs-you";
import { stripPrivate } from "@/industries/education-consultancy/features/home/ai/privacy";
import { createTaskCore } from "@/lib/tasks/create-task";

const T = "tenant-a";
const PHONE = "9741234276";

function seed(masking: boolean, lead: Record<string, unknown> | null = {}) {
  const f = fakeSupabase(
    {
      tenants: [{ id: T, inbox_mask_contacts: masking }],
      conversations: [
        {
          id: "c1", tenant_id: T, channel_id: "web", external_contact_id: "v1", provider: "chatwoot", status: "open", lead_id: lead ? "l1" : null,
          contact_display_name: PHONE, contact_phone: PHONE, last_message_preview: `ring ${PHONE}`, last_message_at: "2026-12-01T00:00:00Z",
          last_message_direction: "inbound", assigned_to_user_id: "handler", unread_count: 0, meta: {},
        },
      ],
      leads: lead ? [{ id: "l1", tenant_id: T, owner_id: "owner-of-lead", assigned_to: "asha", first_name: "Sarita", last_name: "Rai", phone: PHONE, email: null, deleted_at: null, ...lead }] : [],
      tenant_users: [{ tenant_id: T, user_id: "asha", suspended_at: null }, { tenant_id: T, user_id: "gone", suspended_at: "2026-01-01" }],
      tasks: [],
      home_reads: [
        { user_id: "u", tenant_id: T, scope: "me", for_date: "d", made_at: "x", refreshes: 0, feedback: null, points: [
          { claim: `Ring ${PHONE} first`, reason: "waiting", factIds: [] },
          { claim: "3 students are waiting", reason: "since 2026-12-01", factIds: [] },
        ] },
      ],
    },
    { stamp: true },
  );
  state.db = f.db;
  state.alerts = [];
  return f;
}

const viewer = (userId: string, role = "counselor") => ({ tenantId: T, userId, role });
const scoped = () => ({ from: (t: string) => (state.db as { from: (t: string) => unknown }).from(t), raw: () => state.db }) as never;
const create = () => createCallbackTask({ tenantId: T, conversationId: "c1", channelMeta: null, now: Date.parse("2026-12-24T06:00:00Z") });

describe("Home chat cards", () => {
  const home = async (who: string, role?: string) => {
    const snapshot = await getMyInboxSnapshot(T, "handler", role ?? "counselor");
    const [card] = await loadMyConversations(scoped(), viewer(who === "snapshot" ? "handler" : who, role), new Map([["l1", "Sarita Rai"]]));
    return { snapshot: snapshot.items[0], card };
  };

  it("masking off: as stored, with no lead id sent", async () => {
    seed(false);
    const { snapshot, card } = await home("handler");
    expect(snapshot).toMatchObject({ contact_display_name: PHONE, contact_phone: PHONE, last_message_preview: `ring ${PHONE}` });
    expect(snapshot).not.toHaveProperty("lead_id");
    expect(card.preview).toBe(`ring ${PHONE}`);
  });

  it("masking on: masked for the handler, full for the lead's assignee", async () => {
    seed(true);
    expect(JSON.stringify(await home("handler"))).not.toContain(PHONE);
    seed(true);
    expect((await home("asha")).card.preview).toBe(`ring ${PHONE}`);
  });
});

describe("alerts and names", () => {
  const rows = [
    { type: "inbox.assigned", title: `Chat with ${PHONE}`, message: `${"x ".repeat(96)}${PHONE}`.slice(0, 200) },
    { type: "task.assigned", title: "Call back", message: `Call back ${PHONE}` },
    { type: "lead.created", title: "New lead", message: PHONE },
  ];

  it("masks inbox and task alerts only while masking is on", async () => {
    seed(false);
    expect(await maskAlerts(state.db as never, T, rows)).toEqual(rows);
    seed(true);
    const [inbox, task, other] = await maskAlerts(state.db as never, T, rows);
    expect(inbox.title).toBe("Chat with 97•• ••• 276");
    expect(inbox.message).not.toMatch(/97\d/);
    expect(task.message).toBe("Call back 97•• ••• 276");
    expect(other.message).toBe(PHONE);
  });

  it("hand-over alerts say 'a contact' instead of a number", async () => {
    seed(false);
    expect(await alertContactName(state.db as never, T, null, PHONE, "a visitor")).toBe(PHONE);
    seed(true);
    expect(await alertContactName(state.db as never, T, PHONE, PHONE, "a visitor")).toBe("a contact");
    expect(await alertContactName(state.db as never, T, "Sarita", PHONE, "a visitor")).toBe("Sarita");
  });

  it("masks a linked lead named after its number, on call-back tasks only", async () => {
    seed(true);
    const leads = { first_name: "+977", last_name: PHONE };
    const [callback, ordinary] = await maskTaskLeadNames(() => state.db as never, T, [{ source_conversation_id: "c1", leads }, { source_conversation_id: null, leads }]);
    expect(callback.leads).toEqual({ first_name: "+977 97•• ••• 276", last_name: null });
    expect(ordinary.leads).toEqual(leads);
  });
});

describe("Orca", () => {
  it("never reads a masked value, and a saved point with a number isn't shown while masking is on", async () => {
    expect(stripPrivate("call 97•• ••• 276 or sa•••@gmail.com")).toBe("call [phone removed] or [email removed]");
    const load = () => loadStoredRead(scoped(), { userId: "u", tenantId: T }, "me", "d", false);
    seed(false);
    expect((await load())!.points).toHaveLength(2);
    seed(true);
    expect((await load())!.points.map((p) => p.claim)).toEqual(["3 students are waiting"]);
  });
});

describe("call-back tasks", () => {
  beforeEach(() => void (process.env.NEXT_PUBLIC_APP_URL = "https://crm.test"));

  it("masking off: as before (owner first, number in the title), plus the source chat", async () => {
    const db = seed(false);
    await create();
    expect(db.tables.tasks[0]).toMatchObject({ assignee_id: "owner-of-lead", title: `Call back ${PHONE} (website chat)`, source_conversation_id: "c1" });
    expect(db.tables.tasks[0].description).toContain(PHONE);
  });

  it.each([
    ["a live lead with a phone", {}, "asha", ["asha"]],
    ["nobody assigned", { assigned_to: null }, null, ["owner-1", "admin-1"]],
    ["no phone on the lead", { phone: null }, null, ["owner-1", "admin-1"]],
    ["a suspended assignee", { assigned_to: "gone" }, null, ["owner-1", "admin-1"]],
    ["a deleted lead", { deleted_at: "2026-01-01" }, null, ["owner-1", "admin-1"]],
    ["no lead", null, null, ["owner-1", "admin-1"]],
  ] as const)("masking on, %s", async (_name, lead, assignee, alerted) => {
    const db = seed(true, lead);
    await create();
    const task = db.tables.tasks[0];
    expect(task.assignee_id).toBe(assignee);
    expect(state.alerts.map((a) => a.userId)).toEqual(alerted);
    expect(JSON.stringify([task.title, task.description, state.alerts])).not.toContain(PHONE);
    expect(task.description).toContain("https://crm.test/inbox?conversation=c1");
  });

  it("a counselor assigned later gets the task once; an assigned or finished task never moves", async () => {
    const db = seed(true, null);
    await create();
    state.alerts = [];
    expect(await updateCallbackTaskContact(T, "c1", { name: null, phone: PHONE, email: null })).toBe(false);
    db.tables.leads.push({ id: "l1", tenant_id: T, assigned_to: "asha", first_name: "Sarita", last_name: null, phone: PHONE, deleted_at: null });
    db.tables.conversations[0].lead_id = "l1";
    await refreshCallbackTasks(T, "c1");
    await refreshCallbackTasks(T, "c1");
    expect(db.tables.tasks[0]).toMatchObject({ assignee_id: "asha", lead_id: "l1", title: "Call back Sarita (website chat)" });
    expect(state.alerts.map((a) => a.userId)).toEqual(["asha"]);
    db.tables.tasks[0].assignee_id = "admin-choice";
    await refreshCallbackTasks(T, "c1");
    expect(db.tables.tasks[0].assignee_id).toBe("admin-choice");
  });

  it("masking off: a contact update leaves a chat that has a lead alone", async () => {
    const db = seed(false);
    db.tables.conversations[0].contact_phone = null;
    await applyChatwootContactUpdate(state.db as never, { id: "web", tenant_id: T }, { contactId: "v1", phone: PHONE, name: null, email: null, country: null } as never);
    expect(db.tables.conversations[0].contact_phone).toBeNull();
  });
});

describe("task APIs", () => {
  it("don't take source_conversation_id from the browser", async () => {
    const db = seed(true);
    await createTaskCore(scoped(), { tenantId: T, userId: "asha", industryId: "education_consultancy" } as never, { title: "x", source_conversation_id: "c1" } as never, { notify: false } as never);
    expect(db.tables.tasks).toHaveLength(1);
    expect(db.tables.tasks[0]).not.toHaveProperty("source_conversation_id");
  });
});

describe("the admin's row", () => {
  it("counts call-backs without naming anyone", () => {
    expect(unassignedCallbacksRow(0, [], new Date())).toBeNull();
    const row = unassignedCallbacksRow(1, [{ id: "t1", title: "Call back Sarita", createdAt: "2026-12-24T04:00:00Z" }], new Date("2026-12-24T06:00:00Z"))!;
    expect(row.title).toBe("1 call-back needs someone");
    expect(`${row.title} ${row.why}`).not.toContain("Sarita");
    expect(row.actions[0]).toMatchObject({ items: [{ ago: "2 h ago" }] });
  });
});
