// @vitest-environment node
// EDGEX-307 Part A: what each Inbox reply holds, masking off and on. In-memory database, no network.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";
import { resolvePermissions } from "@/lib/api/permissions";
import type { UserRole } from "@/types/database";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown, send: null as unknown }));

vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: async () => state.auth,
  requireAdmin: (a: { role: string }) => a.role === "owner" || a.role === "admin",
}));
vi.mock("@/lib/api/audit", () => ({ createAuditLog: vi.fn(async () => {}) }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => state.db, createClient: async () => state.db }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createRequestLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/lib/leads/visibility-query", () => ({
  visibleLeadsBase: (clients: { service: { from: (t: string) => { select: () => { eq: (c: string, v: unknown) => unknown } } } }, tenantId: string, scope: { userId: string }) => ({
    select: () => (clients.service.from("leads").select().eq("tenant_id", tenantId) as { eq: (c: string, v: unknown) => unknown }).eq("assigned_to", scope.userId),
  }),
}));
vi.mock("@/lib/inbox/send-message", () => ({ sendMessage: vi.fn(async () => state.send), RetryNotAllowedError: class extends Error {} }));
vi.mock("@/lib/storage/provider", () => ({ getStorageProvider: () => ({ getSignedDownloadUrl: async () => "https://files.test/x" }) }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentUserTenant: async () => {
    const a = state.auth as { userId: string; role: string; permissions: unknown; tenantId: string };
    return { userId: a.userId, role: a.role, branchId: null, permissions: a.permissions, tenant: { id: a.tenantId } };
  },
}));
vi.mock("@/components/dashboard/inbox/InboxUI", () => ({ InboxUI: () => null }));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: () => {} }));

import InboxPage from "@/app/(main)/(dashboard)/inbox/page";
import { GET as listRoute } from "@/app/(main)/api/v1/inbox/conversations/route";
import { GET as messagesRoute, POST as replyRoute } from "@/app/(main)/api/v1/inbox/conversations/[id]/messages/route";
import { POST as draftRoute } from "@/app/(main)/api/v1/inbox/conversations/[id]/draft/route";
import { GET as fileRoute } from "@/app/(main)/api/v1/inbox/conversations/[id]/attachments/signed-url/route";
import { GET as popupRoute } from "@/app/(main)/api/v1/inbox/pending-claims/route";
import { GET as settingRoute, PATCH as settingPatch } from "@/app/(main)/api/v1/inbox/masking/route";

const T = "tenant-a";
const HANDLER = "11111111-1111-4111-8111-111111111111";
const ASSIGNEE = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";

const PHONE = "9741234276"; // chat and lead
const EMAIL = "sarita@gmail.com";
const SECOND = "9808765432"; // typed by the student only
const OFFICE = "01-5970000";
const WAMID = `wamid.${Buffer.from(`\x1c\x18\x0d977${PHONE}\x15`).toString("base64")}`;
const LEAKS = [PHONE, SECOND, EMAIL];

function seed(masking: boolean | "unreadable") {
  const base = { tenant_id: T, conversation_id: "c1", direction: "inbound", status: "received", attachments: [] as unknown[] };
  const f = fakeSupabase(
    {
      tenants: [{ id: T, inbox_mask_contacts: masking === true, timezone: "Asia/Kathmandu" }],
      conversations: [
        {
          id: "c1", tenant_id: T, provider: "chatwoot", channel_id: "web", status: "open", lead_id: "l1", ai_autonomy: "off", unread_count: 0,
          assignee_type: "human", assigned_to_user_id: HANDLER, contact_display_name: `+977 ${PHONE}`, contact_phone: `+977${PHONE}`,
          last_message_at: new Date().toISOString(), last_message_direction: "inbound", last_message_preview: `call ${SECOND}`,
          meta: { contact_email: EMAIL }, external_contact_id: PHONE,
        },
      ],
      leads: [{ id: "l1", tenant_id: T, assigned_to: ASSIGNEE, deleted_at: null, first_name: "+977", last_name: PHONE, phone: PHONE, email: EMAIL, pipeline_id: null }],
      lead_lists: [],
      inbox_channels: [{ id: "web", tenant_id: T, provider: "chatwoot", meta: {} }],
      inbox_chat_signals: [],
      home_reads: [
        { id: "mine-today", tenant_id: T, scope: "me", for_date: "today" },
        { id: "business", tenant_id: T, scope: "business", for_date: "today" },
      ],
      messages: [
        { ...base, id: "m1", created_at: "2026-12-01T00:00:00Z", author_type: "customer", content_text: `my other number is ${SECOND}, mail ${EMAIL}`,
          attachments: [{ type: "document", bucket: "inbox-media", path: "p/cv.pdf", filename: `${PHONE}_cv.pdf` }],
          provider_message_id: WAMID, ai_metadata: { phone: PHONE }, interactive_reply: { id: PHONE } },
        { ...base, id: "m2", created_at: "2026-12-02T00:00:00Z", author_type: "human_agent", direction: "outbound", status: "failed",
          content_text: `Is ${SECOND.slice(0, 5)}-${SECOND.slice(5)} right? Call ${OFFICE} or +9779801111111`, error: `[131026] ${PHONE} can't be reached` },
        { ...base, id: "d1", created_at: "2026-12-03T00:00:00Z", author_type: "ai_agent", direction: "outbound", status: "draft", content_text: `We'll ring ${PHONE}` },
      ],
      tenant_users: [HANDLER, ASSIGNEE, OTHER].map((user_id) => ({ tenant_id: T, user_id, role: "staff", branch_id: null, suspended_at: null, positions: null })),
    },
    { fail: (c) => (masking === "unreadable" && c.table === "tenants" ? "down" : null) },
  );
  state.db = f.db;
  return f;
}

function as(userId: string, role: UserRole = "counselor" as UserRole, industryId = "education_consultancy") {
  state.auth = { userId, email: "x@y.z", tenantId: T, role, industryId, branchId: null, permissions: resolvePermissions(role, null) };
}

const p = { params: Promise.resolve({ id: "c1" }) };
const req = (url = "http://t/x", body?: unknown, method = "POST") =>
  new Request(url, body === undefined ? {} : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) as never;
const data = async (res: Response) => (await res.json()).data;
const messages = async () => data(await messagesRoute(req(), p));
const fileLink = () => fileRoute(req("http://t/x?messageId=m1&path=p%2Fcv.pdf"), p);
const everyReply = async () => JSON.stringify([await data(await listRoute(req())), await messages(), await data(await popupRoute())]);

/** Every base64-looking value, decoded: a plain search can't find a number inside a WhatsApp id. */
const decoded = (json: string) => (json.match(/[A-Za-z0-9+/]{16,}={0,2}/g) ?? []).map((s) => Buffer.from(s, "base64").toString("latin1")).join(" ");

beforeEach(() => {
  vi.clearAllMocks();
  state.send = { messageId: "m-out", status: "sent" };
});

describe("masking off", () => {
  it("every reply holds exactly what is stored", async () => {
    seed(false);
    as(OTHER);
    const [chat] = await data(await listRoute(req()));
    expect(chat).toMatchObject({ contact_display_name: `+977 ${PHONE}`, contact_phone: `+977${PHONE}`, last_message_preview: `call ${SECOND}`, meta: { contact_email: EMAIL } });
    expect(chat).not.toHaveProperty("contacts_hidden");
    const [m1, m2] = await messages();
    expect(m1.content_text).toContain(SECOND);
    expect(m1.attachments[0]).toMatchObject({ path: "p/cv.pdf", filename: `${PHONE}_cv.pdf` });
    expect(m1.attachments[0]).not.toHaveProperty("hidden");
    expect(m2.error).toContain(PHONE);
    expect((await fileLink()).status).toBe(200);
  });
});

describe.each([true, "unreadable"] as const)("masking %s", (masking) => {
  beforeEach(() => seed(masking));

  it.each([HANDLER, OTHER])("no phone or email in any reply for %s", async (who) => {
    as(who);
    const all = await everyReply();
    for (const leak of LEAKS) expect(all).not.toContain(leak);
    expect(all.replace(/[\s-]/g, "")).not.toContain(SECOND);
    expect(decoded(all)).not.toContain(PHONE);
    expect(all).not.toContain("provider_message_id");
    const [, m2] = await messages();
    expect(m2.content_text).toContain(OFFICE);
    expect(m2.content_text).toContain("+9779801111111");
  });

  it("files: the handler yes, another counselor no", async () => {
    as(HANDLER);
    expect((await fileLink()).status).toBe(200);
    expect((await messages())[0].attachments[0].path).toBe("p/cv.pdf");
    as(OTHER);
    expect((await fileLink()).status).toBe(403);
    const [m1] = await messages();
    expect(m1.attachments[0]).toMatchObject({ hidden: true, filename: "97•• ••• 276_cv.pdf" });
    expect(m1.attachments[0].path).toBeUndefined();
  });

  it.each([[ASSIGNEE, "counselor"], [OTHER, "admin"], [OTHER, "owner"]])("full details for %s (%s)", async (who, role) => {
    as(who, role as UserRole);
    const [chat] = await data(await listRoute(req()));
    expect(chat.contact_phone).toBe(`+977${PHONE}`);
    expect((await messages())[0].content_text).toContain(SECOND);
  });

  it("WhatsApp's wording in a failed send or approved draft is masked", async () => {
    as(HANDLER);
    state.send = { messageId: "m-out", status: "failed", error: `[131026] ${PHONE} can't be reached` };
    const sent = JSON.stringify(await (await replyRoute(req("http://t/x", { content: "hi" }), p)).json());
    const approved = JSON.stringify(await (await draftRoute(req("http://t/x", { draft_message_id: "d1" }), p)).json());
    for (const reply of [sent, approved]) {
      expect(reply).toContain("[131026]");
      expect(reply).not.toContain(PHONE);
    }
  });
});

describe("the masked row", () => {
  it("masks a lead named after its number, and marks the row for the search hint", async () => {
    seed(true);
    as(ASSIGNEE);
    expect((await data(await listRoute(req())))[0].leads).toMatchObject({ first_name: "+977", last_name: PHONE });
    as(OTHER, "branch_manager" as UserRole);
    state.auth = { ...(state.auth as object), permissions: resolvePermissions("owner" as UserRole, null) }; // opens the lead, isn't its assignee
    const [chat] = await data(await listRoute(req()));
    expect(chat.contacts_hidden).toBe(true);
    expect(chat.leads).toMatchObject({ first_name: "+977 97•• ••• 276", last_name: null, phone: "97•• ••• 276", email: "sa•••@gmail.com" });
  });
});

describe("the Inbox page", () => {
  const firstRow = async () => ((await InboxPage()) as { props: { children: { props: { initialConversations: Record<string, unknown>[] } } } }).props.children.props.initialConversations[0];

  it("shows the lead's counselor the full number, and anyone else none of it", async () => {
    seed(true);
    as(ASSIGNEE);
    expect((await firstRow()).contact_phone).toBe(`+977${PHONE}`);
    as(OTHER);
    expect(JSON.stringify(await firstRow())).not.toContain(PHONE);
  });
});

describe("the setting", () => {
  it.each(["admin", "counselor"])("can't be changed by %s", async (role) => {
    const db = seed(false);
    as(OTHER, role as UserRole);
    expect((await settingPatch(req("http://t/x", { enabled: true }, "PATCH"))).status).toBe(403);
    expect(db.tables.tenants[0].inbox_mask_contacts).toBe(false);
  });

  it("can't be turned on outside education", async () => {
    const db = seed(false);
    as(OTHER, "owner", "it_agency");
    expect((await settingPatch(req("http://t/x", { enabled: true }, "PATCH"))).status).toBe(403);
    expect(db.tables.tenants[0].inbox_mask_contacts).toBe(false);
  });

  it("turning it on clears today's counselor reads only", async () => {
    const db = seed(false);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kathmandu" }).format(new Date());
    db.tables.home_reads.forEach((r) => (r.for_date = today));
    as(OTHER, "owner");
    expect((await data(await settingRoute())).can_change).toBe(true);
    expect((await settingPatch(req("http://t/x", { enabled: true }, "PATCH"))).status).toBe(200);
    expect(db.tables.tenants[0].inbox_mask_contacts).toBe(true);
    expect(db.tables.home_reads.map((r) => r.id)).toEqual(["business"]);
  });
});
