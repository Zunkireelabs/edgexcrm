import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { fakeSupabase } from "@/test/fake-supabase";
import { resolvePermissions } from "@/lib/api/permissions";
import type { AuthContext } from "@/lib/api/auth";

// EDGEX-306: nothing from a chat reaches Home, its drafts or Orca's read for a member who can't use the Inbox.

const state = vi.hoisted(() => ({ auth: null as unknown, db: null as unknown }));
vi.mock("@/lib/api/auth", () => ({ authenticateRequest: async () => state.auth }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => state.db, createClient: async () => state.db }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentUserTenant: async () => ({ tenant: { id: "t", name: "Admizz", timezone: "UTC", config: null } }),
  getMySchedule: async () => [],
  getBranches: async () => [],
  resolveUserNames: async () => new Map(),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/industries/_loader", () => ({ getFeatureAccess: () => true }));
vi.mock("../ai/gate", () => ({ homeAiEnabled: async () => true }));

import { loadDraftContext } from "./draft-context";
import { buildReadFacts } from "./orca-read";
import { POST as read } from "@/app/(main)/api/v1/home/read/route";

const now = new Date();
const today = now.toISOString().slice(0, 10);
const auth = (blocked: boolean) =>
  ({ userId: "u", tenantId: "t", role: "staff", industryId: "education_consultancy", branchId: null, permissions: resolvePermissions("staff", null, blocked) }) as unknown as AuthContext;
const chatPoint = { claim: "c", reason: "r", factIds: ["kind:reply_waiting"] };
const taskPoint = { claim: "t", reason: "r", factIds: ["kind:task_due"] };
let fake: ReturnType<typeof fakeSupabase>;

beforeEach(() => {
  fake = fakeSupabase({
    leads: [{ id: "l1", tenant_id: "t", first_name: "Sita", last_name: "G", assigned_to: "u", deleted_at: null }],
    conversations: [{ id: "c1", tenant_id: "t", lead_id: "l1", assigned_to_user_id: "u", provider: "chatwoot", status: "open", last_message_direction: "inbound", last_message_at: now.toISOString(), last_message_preview: "my secret fee question" }],
    messages: [{ id: "m1", tenant_id: "t", conversation_id: "c1", direction: "inbound", author_type: "customer", status: "received", content_text: "my secret fee question", created_at: now.toISOString() }],
    home_reads: [{ tenant_id: "t", user_id: "u", scope: "me", for_date: today, points: [chatPoint, taskPoint], made_at: now.toISOString(), refreshes: 0, feedback: null }],
  });
  state.db = fake.db;
});

const touched = () => fake.calls.filter((c) => c.table === "conversations" || c.table === "messages").length;

describe("Home drafts", () => {
  it("a blocked member's draft context queries no chat or message", async () => {
    const ctx = await loadDraftContext(auth(true), "l1", "UTC", now);
    expect(touched()).toBe(0);
    expect(ctx).toMatchObject({ messages: [], lastReplyChannel: null });
    expect(JSON.stringify(ctx)).not.toContain("secret");
  });
  it("an allowed member's still does", async () => {
    expect((await loadDraftContext(auth(false), "l1", "UTC", now))!.messages).toHaveLength(1);
  });
});

describe("Orca's read", () => {
  const call = async (body: unknown) => (await (await read(new NextRequest("http://x/r", { method: "POST", body: JSON.stringify(body) }))).json()).data;

  it.each([{ action: "open" }, { action: "feedback", value: 1 }])("saved read, $action: a blocked member gets no chat point", async (body) => {
    state.auth = auth(true);
    expect((await call(body)).read.points).toEqual([taskPoint]);
    expect(fake.tables.home_reads[0].points).toHaveLength(2);
  });

  it("a new read has no chat facts for a blocked member", async () => {
    const facts = async (blocked: boolean) => JSON.stringify(await buildReadFacts(auth(blocked), { name: "A", timezone: "UTC", config: null }, { mode: "own" } as never, now));
    expect(await facts(false)).toContain("reply_waiting");
    const blocked = await facts(true);
    expect(blocked).not.toContain("reply_waiting");
    expect(blocked).not.toContain("secret");
  });
});
