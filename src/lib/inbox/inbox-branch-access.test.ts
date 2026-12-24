import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { canSeeNav, isInboxBlockedByBranch, resolvePermissions, type PositionPermissions } from "@/lib/api/permissions";
import { fakeSupabase, type FakeOptions } from "@/test/fake-supabase";
import { freeStuckChat, inboxAccessOf, listInboxMemberIds, showStuckAsUnassigned, unassignedChatFilter } from "./claim";
import { canAccessConversationLead } from "./scope";

// EDGEX-306: the per-branch Inbox switch, and chats left with someone who can't use the Inbox.

const BRANCHES = [{ id: "ktm", tenant_id: "t", inbox_enabled: true }, { id: "pkr", tenant_id: "t", inbox_enabled: false }];
const noInbox = { permissions: { nav: { mode: "allow", keys: ["/leads"] }, leadScope: "own" } };
const member = (user_id: string, role: string, branch_id: string | null, positions: unknown = null) => ({ tenant_id: "t", user_id, role, branch_id, positions, suspended_at: null });
const held = (id: string, handler: string, over: Record<string, unknown> = {}) => ({
  id, tenant_id: "t", provider: "chatwoot", channel_id: "web", status: "closed", assignee_type: "human", assigned_to_user_id: handler, ...over,
});

const db = (opts: FakeOptions = {}, conversations = [held("c-ktm", "kim"), held("c-pkr", "pat")]) => {
  const fake = fakeSupabase({
    branches: BRANCHES,
    tenant_users: [member("kim", "staff", "ktm"), member("pat", "staff", "pkr"), member("boss", "admin", "pkr"), member("lee", "staff", "ktm", noInbox)],
    inbox_channels: [{ id: "wa-off", tenant_id: "t", provider: "whatsapp", meta: {} }],
    conversations,
    messages: [],
  }, opts);
  return { ...fake, client: fake.db as unknown as SupabaseClient };
};

describe("the rule", () => {
  it.each([
    ["member of a branch that is on", "ktm", BRANCHES, false],
    ["member of a branch that is off", "pkr", BRANCHES, true],
    ["no branch, one branch off", null, BRANCHES, true],
    ["no branch, all on", null, [BRANCHES[0]], false],
    ["no branches at all", null, [], false],
    ["branches couldn't be read", "ktm", undefined, true],
  ])("%s", (_name, branch, rows, blocked) => {
    expect(isInboxBlockedByBranch(branch, rows)).toBe(blocked);
  });

  it("blocks a member even if the position allows the Inbox, never an owner or admin", () => {
    const allows = { nav: { mode: "allow", keys: ["/inbox"] }, leadScope: "own", pipelines: { mode: "all" }, dashboard: { widgets: { mode: "all" } } } as PositionPermissions;
    expect(canSeeNav(resolvePermissions("staff", allows, true), "/inbox")).toBe(false);
    expect(canSeeNav(resolvePermissions("staff", null, true), "/inbox")).toBe(false);
    expect(canSeeNav(resolvePermissions("staff", null, true), "/leads")).toBe(true);
    expect(canSeeNav(resolvePermissions("admin", null, true), "/inbox")).toBe(true);
    expect(canSeeNav(resolvePermissions("owner", null, true), "/inbox")).toBe(true);
  });

  it("refuses a blocked member a chat even on their own lead, without looking the lead up", async () => {
    const auth = { tenantId: "t", userId: "pat", branchId: "pkr", permissions: resolvePermissions("staff", null, true) };
    const noClient = {} as SupabaseClient;
    expect(await canAccessConversationLead({ user: noClient, service: noClient }, auth, "lead-1", "chatwoot")).toBe(false);
  });

  it("lists only members who can use the Inbox", async () => {
    expect((await listInboxMemberIds(db().client, "t")).sort()).toEqual(["boss", "kim"]);
  });
});

describe("a chat whose handler can't use the Inbox", () => {
  const chat = { tenantId: "t", conversationId: "c-pkr", channelId: "web", provider: "chatwoot", handlerId: "pat" };

  it("is freed and reopened when the student writes", async () => {
    const f = db();
    expect(await freeStuckChat(f.client, chat)).toBe(true);
    expect(f.tables.conversations[1]).toMatchObject({ assignee_type: "unassigned", assigned_to_user_id: null, status: "open", snoozed_until: null });
    expect(f.tables.messages).toHaveLength(1);
  });

  it.each([
    ["the handler can use it", {}, { handlerId: "kim", conversationId: "c-ktm" }],
    ["WhatsApp without 'must accept'", {}, { provider: "whatsapp", channelId: "wa-off" }],
    ["the branch lookup fails", { fail: (c: { table: string }) => (c.table === "branches" ? "down" : null) }, {}],
    ["the member lookup fails", { fail: (c: { table: string }) => (c.table === "tenant_users" ? "down" : null) }, {}],
  ])("is left alone when %s", async (_name, opts, over) => {
    const f = db(opts as FakeOptions);
    expect(await freeStuckChat(f.client, { ...chat, ...over })).toBe(false);
    expect(f.tables.conversations.map((c) => c.assigned_to_user_id)).toEqual(["kim", "pat"]);
    expect(f.tables.messages).toHaveLength(0);
  });

  it("a removed member can't use it; a failed lookup is unknown", async () => {
    expect(await inboxAccessOf(db().client, "t", "gone")).toBe(false);
    expect(await inboxAccessOf(db({ fail: (c) => (c.table === "branches" ? "down" : null) }).client, "t", "kim")).toBeNull();
  });

  it("shows as unassigned on screen, without writing", async () => {
    const f = db();
    const out = await showStuckAsUnassigned(f.client, "t", f.tables.conversations);
    expect(out.map((c) => c.assigned_to_user_id)).toEqual(["kim", null]);
    expect(f.calls.every((c) => c.op === "select")).toBe(true);
  });

  it("is in the 'Unassigned' database filter; a chat with a working handler isn't", async () => {
    const f = db({}, [held("c-ktm", "kim"), held("c-pkr", "pat"), held("free", "x", { assignee_type: "unassigned", assigned_to_user_id: null })]);
    const filter = await unassignedChatFilter(f.client, "t");
    const { data } = await f.db.from("conversations").select().or(filter!);
    expect((data as { id: string }[]).map((c) => c.id)).toEqual(["c-pkr", "free"]);
    expect(await unassignedChatFilter(db({ fail: (c) => (c.table === "tenant_users" ? "down" : null) }).client, "t")).toBeNull();
  });
});
