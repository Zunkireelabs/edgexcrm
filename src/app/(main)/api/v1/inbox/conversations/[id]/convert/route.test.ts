// EDGEX-307: who may convert, what the reply says, and who may set a chat's lead_id.
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AuthContext } from "@/lib/api/auth";
import { resolvePermissions } from "@/lib/api/permissions";

const { convert, open } = vi.hoisted(() => ({ convert: vi.fn(), open: vi.fn() }));
let auth: AuthContext;
let conv: Record<string, unknown>;
let lead: { id: string } | null;
const updates: unknown[] = [];

vi.mock("@/lib/api/auth", () => ({ authenticateRequest: async () => auth, requireAdmin: (a: { role: string }) => a.role === "owner" || a.role === "admin" }));
vi.mock("@/lib/inbox/scope", () => ({ canAccessConversationLead: async () => true, canSeeLinkedLead: async () => true }));
vi.mock("@/lib/inbox/conversation-shape", () => ({ canOpenLead: open, toClientConversations: async (_d: unknown, _a: unknown, rows: unknown[]) => rows }));
vi.mock("@/lib/inbox/convert", () => ({ convertConversation: convert }));
vi.mock("@/lib/notifications", () => ({ createNotification: async () => {}, NotificationTypes: {} }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({}),
  createServiceClient: async () => ({
    from: (table: string) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b: any = {
        select: () => b, eq: () => b, is: () => b,
        update: (p: unknown) => (updates.push(p), b),
        maybeSingle: async () => ({ data: table === "leads" ? lead : conv, error: null }),
        single: async () => ({ data: conv, error: null }),
      };
      return b;
    },
  }),
}));

import { POST } from "./route";
import { PATCH } from "../route";

const as = (role: string, userId = "u1"): AuthContext => ({ userId, tenantId: "t1", role, permissions: resolvePermissions(role as AuthContext["role"], null) }) as unknown as AuthContext;
const params = { params: Promise.resolve({ id: "conv-1" }) };
const post = () => POST({} as never, params);
const patch = (body: unknown) => PATCH({ json: async () => body } as never, params);

beforeEach(() => {
  auth = as("staff");
  conv = { id: "conv-1", provider: "chatwoot", assignee_type: "human", assigned_to_user_id: "u1", lead_id: null };
  lead = { id: "lead-1" };
  updates.length = 0;
  convert.mockReset().mockResolvedValue({ result: "created", leadId: "lead-1" });
  open.mockReset().mockResolvedValue(true);
});

describe("POST convert", () => {
  it("the handler converts, and gets the id only when they can open the lead", async () => {
    expect((await (await post()).json()).data).toEqual({ result: "created", lead_id: "lead-1" });
    open.mockResolvedValue(false);
    expect((await (await post()).json()).data).toEqual({ result: "created" });
  });
  it("someone else is refused on a chat that must be accepted; an admin isn't", async () => {
    auth = as("staff", "u2");
    expect((await post()).status).toBe(403);
    expect(convert).not.toHaveBeenCalled();
    auth = as("admin", "u2");
    expect((await post()).status).toBe(200);
  });
  it("with 'must accept' off, anyone who can open the chat may convert", async () => {
    conv = { ...conv, provider: "whatsapp", assigned_to_user_id: null, assignee_type: "unassigned" };
    expect((await post()).status).toBe(200);
  });
});

describe("PATCH lead_id", () => {
  it("is refused for a non-admin, even the handler", async () => {
    expect((await patch({ lead_id: "lead-1" })).status).toBe(403);
    expect(updates).toEqual([]);
  });
  it("an admin may set a live lead of this tenant, or clear it, but nothing else", async () => {
    auth = as("admin");
    expect((await patch({ lead_id: "lead-1" })).status).toBe(200);
    expect((await patch({ lead_id: null })).status).toBe(200);
    lead = null;
    expect((await patch({ lead_id: "gone-or-another-tenant" })).status).toBe(422);
    expect((await patch({ lead_id: "hidden" })).status).toBe(422);
    expect(updates).toHaveLength(2);
  });
});
