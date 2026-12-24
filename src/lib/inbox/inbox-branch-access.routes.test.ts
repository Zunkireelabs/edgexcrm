import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";
import { resolvePermissions, type PositionPermissions } from "@/lib/api/permissions";
import { buildNavCatalog } from "@/lib/settings/catalogs";
import type { UserRole } from "@/types/database";

// EDGEX-306 through the routes: who may assign a chat, stuck chats, the branch switch, saved reads and old alerts.

const state = vi.hoisted(() => ({ auth: null as unknown, db: null as unknown }));
const invalidate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: async () => state.auth,
  requireAdmin: (a: { role: string }) => a.role === "owner" || a.role === "admin",
  invalidateAuthCache: invalidate,
}));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => state.db, createClient: async () => state.db }));

import { PATCH as patchChat } from "@/app/(main)/api/v1/inbox/conversations/[id]/route";
import { POST as claim } from "@/app/(main)/api/v1/inbox/conversations/[id]/claim/route";
import { POST as createBranch } from "@/app/(main)/api/v1/branches/route";
import { PATCH as patchBranch } from "@/app/(main)/api/v1/branches/[id]/route";
import { GET as getChat } from "@/app/(main)/api/v1/inbox/conversations/[id]/route";
import { GET as getMessages } from "@/app/(main)/api/v1/inbox/conversations/[id]/messages/route";
import { GET as signedUrl } from "@/app/(main)/api/v1/inbox/conversations/[id]/attachments/signed-url/route";
import { POST as handover } from "@/app/(main)/api/v1/inbox/conversations/[id]/handover/route";
import { GET as listChats } from "@/app/(main)/api/v1/inbox/conversations/route";
import { GET as badgeCounts } from "@/app/(main)/api/v1/badge-counts/route";
import { GET as pipelines } from "@/app/(main)/api/v1/pipelines/route";
import { GET as notifications } from "@/app/(main)/api/v1/notifications/route";
import { loadStoredRead } from "@/industries/education-consultancy/features/home/server/stored-read";
import { readChatMessages } from "@/industries/education-consultancy/features/home/server/draft-context";
import type { ScopedClient } from "@/lib/supabase/scoped";

const T = "t";
const [KIM, PAT, BOSS] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
const member = (user_id: string, role: string, branch_id: string) => ({ tenant_id: T, user_id, role, branch_id, positions: null, suspended_at: null });

function setup(branches = [{ id: "ktm", tenant_id: T, inbox_enabled: true }, { id: "pkr", tenant_id: T, inbox_enabled: false }]) {
  const chat = (id: string, over: Record<string, unknown>) => ({ id, tenant_id: T, lead_id: null, channel_id: "c", status: "open", meta: {}, inbox_channels: {}, assignee_type: "unassigned", assigned_to_user_id: null, ...over });
  const fake = fakeSupabase({
    branches,
    tenant_users: [member(KIM, "staff", "ktm"), member(PAT, "staff", "pkr"), member(BOSS, "admin", "pkr")],
    conversations: [chat("mail", { provider: "email" }), chat("stuck", { provider: "chatwoot", assignee_type: "human", assigned_to_user_id: PAT })],
    inbox_channels: [],
    messages: [],
    notifications: [
      { id: "n1", tenant_id: T, user_id: PAT, type: "inbox.message_received", message: "hi", read_at: null },
      { id: "n2", tenant_id: T, user_id: PAT, type: "task.assigned", message: "x", read_at: null },
    ],
  });
  state.db = { ...fake.db, auth: { admin: { getUserById: async () => ({ data: { user: { user_metadata: { name: "Kim" } } } }) } } };
  return fake;
}

const as = (userId: string, role: UserRole, blocked = false) => {
  state.auth = { userId, tenantId: T, role, industryId: "education_consultancy", branchId: null, permissions: resolvePermissions(role, null, blocked), entitlements: { maxBranches: 10 } };
};
const req = (body?: unknown, url = "http://t/x") => new Request(url, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) as never;
const p = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => invalidate.mockClear());

describe("assigning a chat through PATCH", () => {
  // The gap this rule closes: with "must accept" off, the chat lock lets anyone who can read the chat change it.
  const whatsapp = () => {
    const f = setup();
    Object.assign(f.tables.conversations[0], { provider: "whatsapp", inbox_channels: { accept_required: false } });
    return f;
  };

  it("WhatsApp with 'must accept' off: a non-admin is refused and the assignee is unchanged", async () => {
    const f = whatsapp();
    as(KIM, "staff");
    expect((await patchChat(req({ assigned_to_user_id: KIM, assignee_type: "human" }), p("mail"))).status).toBe(403);
    expect(f.tables.conversations[0]).toMatchObject({ assigned_to_user_id: null, assignee_type: "unassigned" });
  });

  it("WhatsApp with 'must accept' off: an admin can assign it", async () => {
    const f = whatsapp();
    as(BOSS, "admin");
    expect((await patchChat(req({ assigned_to_user_id: KIM, assignee_type: "human" }), p("mail"))).status).toBe(200);
    expect(f.tables.conversations[0]).toMatchObject({ assigned_to_user_id: KIM, assignee_type: "human" });
  });

  it.each([KIM, BOSS])("a non-admin can't assign anyone (%s)", async (target) => {
    const f = setup();
    as(KIM, "staff");
    const res = await patchChat(req({ assigned_to_user_id: target, assignee_type: "human" }), p("mail"));
    expect(res.status).toBe(403);
    expect(f.tables.conversations[0].assigned_to_user_id).toBeNull();
  });

  it("an admin can't give a chat to someone who can't open the Inbox, and can to someone who can", async () => {
    const f = setup();
    as(BOSS, "admin");
    expect((await patchChat(req({ assigned_to_user_id: PAT, assignee_type: "human" }), p("mail"))).status).toBe(422);
    expect(f.tables.conversations[0].assigned_to_user_id).toBeNull();
    await patchChat(req({ assigned_to_user_id: KIM, assignee_type: "human" }), p("mail"));
    expect(f.tables.conversations[0].assigned_to_user_id).toBe(KIM);
  });
});

it("another member can accept a chat whose handler can't use the Inbox", async () => {
  const f = setup();
  as(KIM, "staff");
  expect((await claim(req(), p("stuck"))).status).toBe(200);
  expect(f.tables.conversations[1].assigned_to_user_id).toBe(KIM);
});

describe("branches", () => {
  it("a new branch starts off when another is off, and on when all are on", async () => {
    for (const [branches, expected] of [[undefined, false], [[{ id: "ktm", tenant_id: T, inbox_enabled: true }], true]] as const) {
      const f = branches ? setup([...branches]) : setup();
      as(BOSS, "admin");
      expect((await createBranch(req({ name: "New" }))).status).toBe(201);
      expect(f.tables.branches.at(-1)!.inbox_enabled).toBe(expected);
    }
  });

  it("the switch takes only a boolean from an admin, and clears the auth cache", async () => {
    const f = setup();
    as(KIM, "staff");
    expect((await patchBranch(req({ inbox_enabled: false }), p("ktm"))).status).toBe(403);
    as(BOSS, "admin");
    expect((await patchBranch(req({ inbox_enabled: "false" }), p("ktm"))).status).toBe(422);
    expect(invalidate).not.toHaveBeenCalled();
    expect((await patchBranch(req({ inbox_enabled: false }), p("ktm"))).status).toBe(200);
    expect(f.tables.branches[0].inbox_enabled).toBe(false);
    expect(invalidate).toHaveBeenCalled();
  });
});

it("old inbox alerts are left out of a blocked member's list and unread count", async () => {
  setup();
  as(PAT, "staff", true);
  const { data } = await (await notifications(req(undefined, "http://t/api/v1/notifications"))).json();
  expect(data.notifications.map((n: { id: string }) => n.id)).toEqual(["n2"]);
  expect(data.unread_count).toBe(1);
});

it("a saved read loses its chat points for a blocked member only; the row is unchanged", async () => {
  const points = [{ factIds: ["kind:reply_waiting"] }, { factIds: ["item:reply_waiting:l1"] }, { factIds: ["kind:task_due"] }];
  const f = fakeSupabase({ home_reads: [{ user_id: "u", scope: "me", for_date: "d", points, made_at: "m", refreshes: 0, feedback: null }] });
  const db = { ...f.db, raw: () => f.db } as unknown as ScopedClient;
  const who = { userId: "u", tenantId: T };
  expect((await loadStoredRead(db, who, "me", "d", true))!.points).toEqual([points[2]]);
  expect((await loadStoredRead(db, who, "me", "d", false))!.points).toHaveLength(3);
  expect(f.tables.home_reads[0].points).toHaveLength(3);
});

it("knows a draft built from chat messages by its records-read line", () => {
  expect(readChatMessages(["Sita's record", "your last 3 messages with Sita"])).toBe(true);
  expect(readChatMessages(["your last message with Sita"])).toBe(false);
  expect(readChatMessages(["your last 1 message with Sita"])).toBe(true);
  expect(readChatMessages(["your last 2 notes"])).toBe(false);
});

// Both ways to be blocked: the branch is off, or the position hides the Inbox in a branch that is on.
const noInboxPosition = { nav: { mode: "allow", keys: ["/leads"] }, leadScope: "own", pipelines: { mode: "all" }, dashboard: { widgets: { mode: "all" } } } as PositionPermissions;
const BLOCKED = [
  ["branch off", () => resolvePermissions("staff", null, true)],
  ["position hides the Inbox", () => resolvePermissions("staff", noInboxPosition)],
] as const;
const withPermissions = (userId: string, permissions: unknown) => {
  as(userId, "staff");
  Object.assign(state.auth as object, { permissions });
};
const get = (url = "http://t/x") => ({ url, nextUrl: new URL(url) }) as never;

describe.each(BLOCKED)("a blocked member (%s), on a chat about their own lead", (_name, permissions) => {
  it("is refused on the chat, its messages, its files and Accept", async () => {
    const f = setup();
    f.tables.leads = [{ id: "l1", tenant_id: T, assigned_to: PAT, deleted_at: null }];
    Object.assign(f.tables.conversations[1], { lead_id: "l1", assignee_type: "unassigned", assigned_to_user_id: null });
    withPermissions(PAT, permissions());
    expect((await getChat(get(), p("stuck"))).status).toBe(403);
    expect((await getMessages(get(), p("stuck"))).status).toBe(403);
    expect((await signedUrl(get("http://t/x?messageId=m&path=a"), p("stuck"))).status).toBe(403);
    expect((await claim(req(), p("stuck"))).status).toBe(403);
    expect(f.tables.conversations[1].assigned_to_user_id).toBeNull();
  });

  it("gets an unread badge count without inbox alerts", async () => {
    setup();
    withPermissions(PAT, permissions());
    expect((await (await badgeCounts()).json()).data.unread_notifications).toBe(1);
  });
});

it("two people accepting a stuck chat at once: exactly one wins", async () => {
  const f = setup();
  f.tables.tenant_users.push(member("44444444-4444-4444-8444-444444444444", "staff", "ktm"));
  const first = (as(KIM, "staff"), claim(req(), p("stuck")));
  const second = (as("44444444-4444-4444-8444-444444444444", "staff"), claim(req(), p("stuck")));
  expect((await Promise.all([first, second])).map((r) => r.status).sort()).toEqual([200, 409]);
  expect(f.tables.messages).toHaveLength(1); // one "accepted this chat" note
});

it("a chat can't be handed to someone whose branch is switched off", async () => {
  const f = setup();
  Object.assign(f.tables.conversations[1], { assigned_to_user_id: KIM });
  as(KIM, "staff");
  const res = await handover(req({ to_user_id: PAT }), p("stuck"));
  expect(res.status).toBe(422);
  expect(f.tables.conversations[1].assigned_to_user_id).toBe(KIM);
});

describe("GET /inbox/conversations?assignee=unassigned", () => {
  const rows = (f: ReturnType<typeof setup>) => {
    const base = f.tables.conversations[1];
    f.tables.conversations = [
      { ...base, id: "free", assignee_type: "unassigned", assigned_to_user_id: null, last_message_at: "2026-12-03" },
      { ...base, id: "held", assigned_to_user_id: KIM, last_message_at: "2026-12-02" },
      { ...base, id: "stuck", assigned_to_user_id: PAT, last_message_at: "2026-12-01" },
    ];
  };
  const page = async (offset: number) =>
    (await (await listChats(get(`http://t/x?assignee=unassigned&limit=1&offset=${offset}`))).json()).data as { id: string; assigned_to_user_id: string | null }[];

  it.each([["admin", BOSS], ["restricted member", KIM]])("has the stuck chat on the second page (%s)", async (who, userId) => {
    rows(setup());
    as(userId, who === "admin" ? "admin" : "staff");
    expect((await page(0)).map((c) => c.id)).toEqual(["free"]);
    expect(await page(1)).toEqual([expect.objectContaining({ id: "stuck", assigned_to_user_id: null })]);
  });

  it("works as before when the members can't be read", async () => {
    const f = setup();
    rows(f);
    const db = state.db as { from: (t: string) => unknown };
    const from = db.from;
    state.db = { ...db, from: (t: string) => (t === "tenant_users" ? fakeSupabase({}, { fail: () => "down" }).db.from(t) : from(t)) };
    as(BOSS, "admin");
    expect((await page(0)).map((c) => c.id)).toEqual(["free"]);
    expect(await page(1)).toEqual([]);
  });
});

it("a position with every page ticked except Inbox still reads pipelines and is refused the Inbox", async () => {
  setup();
  const keys = buildNavCatalog("education_consultancy").map((i) => i.key).filter((k) => k !== "/inbox");
  withPermissions(KIM, resolvePermissions("staff", { ...noInboxPosition, nav: { mode: "allow", keys } }));
  expect((await pipelines()).status).toBe(200);
  expect((await getChat(get(), p("mail"))).status).toBe(403);
  expect((await (await listChats(get())).json()).data).toEqual([]);
});
