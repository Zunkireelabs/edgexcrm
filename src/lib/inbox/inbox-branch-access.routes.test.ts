import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";
import { resolvePermissions } from "@/lib/api/permissions";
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
});

it("a saved read loses its chat points for a blocked member only; the row is unchanged", async () => {
  const points = [{ factIds: ["kind:reply_waiting"] }, { factIds: ["item:reply_waiting:l1"] }, { factIds: ["kind:task_due"] }];
  const f = fakeSupabase({ home_reads: [{ user_id: "u", scope: "me", for_date: "d", points, made_at: "m", refreshes: 0, feedback: null }] });
  const db = f.db as unknown as ScopedClient;
  expect((await loadStoredRead(db, "u", "me", "d", true))!.points).toEqual([points[2]]);
  expect((await loadStoredRead(db, "u", "me", "d", false))!.points).toHaveLength(3);
  expect(f.tables.home_reads[0].points).toHaveLength(3);
});

it("knows a draft built from chat messages by its records-read line", () => {
  expect(readChatMessages(["Sita's record", "your last 3 messages with Sita"])).toBe(true);
  expect(readChatMessages(["your last message with Sita"])).toBe(false);
  expect(readChatMessages(["your last 1 message with Sita"])).toBe(true);
  expect(readChatMessages(["your last 2 notes"])).toBe(false);
});
