// @vitest-environment node
//
// WhatsApp "counselors must accept": who can reach which chat through the API routes and the Inbox page. The main risk of the
// feature is that "must be accepted" turns into "everyone may read it", so one fixture holds every kind of WhatsApp chat and
// every surface is asked about each of them, as a counselor who can see none of the leads. In-memory database, no network.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";
import { resolvePermissions } from "@/lib/api/permissions";
import type { AuthContext } from "@/lib/api/auth";
import type { UserRole } from "@/types/database";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));

vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: async () => state.auth,
  requireAdmin: (a: { role: string }) => a.role === "owner" || a.role === "admin",
}));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => state.db, createClient: async () => state.db }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createRequestLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
// Lead visibility itself is tested elsewhere: here an own-scope person sees the leads assigned to them.
vi.mock("@/lib/leads/visibility-query", () => ({
  visibleLeadsBase: (clients: { service: { from: (t: string) => { select: () => { eq: (c: string, v: unknown) => unknown } } } }, tenantId: string, scope: { userId: string }) => ({
    select: () => (clients.service.from("leads").select().eq("tenant_id", tenantId) as { eq: (c: string, v: unknown) => unknown }).eq("assigned_to", scope.userId),
  }),
}));
vi.mock("@/lib/inbox/send-message", () => ({
  sendMessage: vi.fn(async () => ({ messageId: "m-out", providerMessageId: "wamid.out", status: "sent" })),
  RetryNotAllowedError: class extends Error {},
}));
vi.mock("@/lib/inbox/whatsapp-templates-server", () => ({
  loadConversationTemplates: async () => ({ ok: true, templates: [], unsupportedCount: 0 }),
}));
vi.mock("@/lib/storage/provider", () => ({ getStorageProvider: () => ({ getSignedDownloadUrl: async () => "https://files.test/x" }) }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentUserTenant: async () => {
    const a = state.auth as AuthContext;
    return { userId: a.userId, role: a.role, branchId: null, permissions: a.permissions, tenant: { id: a.tenantId } };
  },
}));
vi.mock("@/components/dashboard/inbox/InboxUI", () => ({ InboxUI: () => null }));
vi.mock("next/navigation", () => ({ redirect: () => { throw new Error("redirect"); } }));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: () => {} }));

import { GET as listRoute } from "@/app/(main)/api/v1/inbox/conversations/route";
import { GET as chatRoute, PATCH as patchRoute } from "@/app/(main)/api/v1/inbox/conversations/[id]/route";
import { GET as messagesRoute, POST as replyRoute } from "@/app/(main)/api/v1/inbox/conversations/[id]/messages/route";
import { POST as draftRoute } from "@/app/(main)/api/v1/inbox/conversations/[id]/draft/route";
import { GET as templatesRoute } from "@/app/(main)/api/v1/inbox/conversations/[id]/templates/route";
import { GET as attachmentRoute } from "@/app/(main)/api/v1/inbox/conversations/[id]/attachments/signed-url/route";
import { POST as claimRoute } from "@/app/(main)/api/v1/inbox/conversations/[id]/claim/route";
import { POST as handoverRoute } from "@/app/(main)/api/v1/inbox/conversations/[id]/handover/route";
import { GET as popupRoute } from "@/app/(main)/api/v1/inbox/pending-claims/route";
import { POST as convertRoute } from "@/app/(main)/api/v1/inbox/conversations/[id]/convert/route";
import { POST as giveBackRoute } from "@/app/(main)/api/v1/inbox/conversations/[id]/give-back/route";
import { resolveInboundRecipients } from "@/lib/inbox/inbound-recipients";
import InboxPage from "@/app/(main)/(dashboard)/inbox/page";
import { sendMessage } from "@/lib/inbox/send-message";

const T = "tenant-a";
const NISHA = "11111111-1111-4111-8111-111111111111";
const RAM = "22222222-2222-4222-8222-222222222222";
const ADMIN = "33333333-3333-4333-8333-333333333333";
const now = () => new Date().toISOString();
const needs = () => ({ needs_human: { at: now(), reason: "asked_for_person" }, wa_request: { at: now(), state: "waiting" } });
const on = { accept_required: true };

function chat(id: string, over: Record<string, unknown> = {}) {
  return {
    id, tenant_id: T, provider: "whatsapp", channel_id: "wa-on", inbox_channels: on, status: "open", lead_id: "lead-of-ram",
    assignee_type: "unassigned", assigned_to_user_id: null, ai_autonomy: "off", meta: {}, unread_count: 0,
    last_message_at: now(), last_message_direction: "inbound", last_message_preview: "hello", contact_display_name: id, contact_phone: "+9779800000000",
    ...over,
  };
}
const owned = (by: string) => ({ assignee_type: "human", assigned_to_user_id: by });

function seed() {
  const conversations = [
    chat("waiting", { meta: needs() }),
    chat("waiting-no-lead", { lead_id: null, meta: needs() }),
    chat("mine", owned(NISHA)),
    chat("theirs", owned(RAM)),
    chat("ordinary"),
    chat("ordinary-no-lead", { lead_id: null }),
    chat("closed-waiting", { status: "closed", meta: needs() }),
    chat("off-waiting", { channel_id: "wa-off", inbox_channels: {}, meta: needs() }),
    chat("off-mine", { channel_id: "wa-off", inbox_channels: {}, ...owned(NISHA) }),
    chat("other-company", { tenant_id: "tenant-b", channel_id: "wa-b", meta: needs() }),
  ];
  const f = fakeSupabase({
    conversations,
    inbox_channels: [
      { id: "wa-on", tenant_id: T, provider: "whatsapp", meta: on },
      { id: "wa-off", tenant_id: T, provider: "whatsapp", meta: {} },
      { id: "wa-b", tenant_id: "tenant-b", provider: "whatsapp", meta: on },
    ],
    leads: [{ id: "lead-of-ram", tenant_id: T, assigned_to: RAM, deleted_at: null, list_id: null }],
    lead_lists: [],
    // EDGEX-307: masking off. Without a tenant row the setting can't be read, and everything is masked.
    tenants: [{ id: T, inbox_mask_contacts: false }],
    messages: conversations.map((c) => ({
      id: `file-${c.id}`, tenant_id: c.tenant_id, conversation_id: c.id, direction: "inbound", status: "received", created_at: now(),
      attachments: [{ bucket: "inbox-media", path: `p/${c.id}.jpg` }],
    })).concat(conversations.map((c) => ({
      id: `draft-${c.id}`, tenant_id: c.tenant_id, conversation_id: c.id, direction: "outbound", status: "draft", created_at: now(),
      attachments: [], content_text: "draft words",
    } as never))),
    tenant_users: [NISHA, RAM, ADMIN].map((user_id) => ({ tenant_id: T, user_id, role: user_id === ADMIN ? "admin" : "staff", branch_id: null, suspended_at: null, positions: null })),
  });
  state.db = { ...f.db, auth: { admin: { getUserById: async (id: string) => ({ data: { user: { user_metadata: { name: id === RAM ? "Ram" : "Nisha" } } } }) } } };
  return f;
}

function as(userId: string, role: UserRole) {
  state.auth = { userId, email: "x@y.z", tenantId: T, role, industryId: "education_consultancy", branchId: null, permissions: resolvePermissions(role, null) };
}

const p = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (url = "http://t/x", body?: unknown) =>
  new Request(url, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) as never;

const ALL = ["waiting", "waiting-no-lead", "mine", "theirs", "ordinary", "ordinary-no-lead", "closed-waiting", "off-waiting", "off-mine", "other-company"];
/** What a counselor who can see none of the leads may reach. Everything else must be closed to them. */
const MAY = new Set(["waiting", "waiting-no-lead", "mine"]);
const HIDDEN = ALL.filter((id) => !MAY.has(id));

let db: ReturnType<typeof seed>;
beforeEach(() => {
  vi.clearAllMocks();
  db = seed();
  as(NISHA, "staff" as UserRole);
});

describe("a counselor who can see none of the leads", () => {
  it("list: only waiting chats and their own", async () => {
    const res = await listRoute(req("http://t/x?status=all&limit=100"));
    const ids = ((await res.json()).data as { id: string }[]).map((c) => c.id);
    expect(ids.sort()).toEqual([...MAY].sort());
  });

  it("page: the same set as the list (open chats)", async () => {
    const el = (await InboxPage()) as { props: { children: { props: { initialConversations: { id: string }[] } } } };
    const ids = el.props.children.props.initialConversations.map((c) => c.id);
    expect(ids.sort()).toEqual([...MAY].sort());
  });

  it("pop-up: only chats waiting for a person, marked WhatsApp", async () => {
    const cards = (await (await popupRoute()).json()).data as { id: string; channel?: string }[];
    expect(cards.map((c) => c.id).sort()).toEqual(["waiting", "waiting-no-lead"]);
    expect(cards.every((c) => c.channel === "WhatsApp")).toBe(true);
  });

  describe.each(ALL)("%s", (id) => {
    const ok = MAY.has(id);
    it(`chat: ${ok ? "opens" : "closed"}`, async () => {
      const res = await chatRoute(req(), p(id));
      if (ok) expect(res.status).toBe(200);
      else expect([403, 404]).toContain(res.status);
    });
    it(`messages: ${ok ? "opens" : "closed"}`, async () => {
      const res = await messagesRoute(req(), p(id));
      if (ok) expect(res.status).toBe(200);
      else expect([403, 404]).toContain(res.status);
    });
    it(`templates: ${ok ? "opens" : "closed"}`, async () => {
      const res = await templatesRoute(req(), p(id));
      if (ok) expect(res.status).toBe(200);
      else expect([403, 404]).toContain(res.status);
    });
    it(`attachment link: ${ok ? "given" : "refused"}`, async () => {
      const res = await attachmentRoute(req(`http://t/x?messageId=file-${id}&path=${encodeURIComponent(`p/${id}.jpg`)}`), p(id));
      if (ok) expect(res.status).toBe(200);
      else expect([403, 404]).toContain(res.status);
    });
  });

  it.each(HIDDEN)("draft: nothing is sent into %s", async (id) => {
    const res = await draftRoute(req("http://t/x", { draft_message_id: `draft-${id}` }), p(id));
    expect([403, 404]).toContain(res.status);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it.each(HIDDEN.filter((id) => id !== "theirs"))("claim: %s can't be accepted by guessing its id", async (id) => {
    const before = JSON.stringify(db.tables.conversations.find((c) => c.id === id));
    const res = await claimRoute(req(), p(id));
    expect(res.status).not.toBe(200);
    expect(JSON.stringify(db.tables.conversations.find((c) => c.id === id))).toBe(before);
  });

  it("claim: a teammate's chat that never waited for everyone is a plain 404, with no name", async () => {
    const res = await claimRoute(req(), p("theirs"));
    expect(res.status).toBe(404);
    expect(JSON.stringify(await res.json())).not.toMatch(/Ram|22222222/);
  });

  it("hand over: a teammate's chat they can't read is a 404, with no name", async () => {
    const res = await handoverRoute(req("http://t/x", { to_user_id: NISHA }), p("theirs"));
    expect(res.status).toBe(404);
    expect(JSON.stringify(await res.json())).not.toMatch(/Ram|22222222/);
  });

  it("a waiting chat comes without the lead's name, email or phone", async () => {
    db.tables.conversations.find((c) => c.id === "waiting")!.leads = { id: "lead-of-ram", first_name: "Secret", email: "s@x.co", phone: "123" };
    const json = await (await chatRoute(req(), p("waiting"))).json();
    expect(json.data.leads).toBeNull();
  });

  it("can accept a waiting chat, keeps it afterwards, and loses it when a teammate has it", async () => {
    expect((await claimRoute(req(), p("waiting"))).status).toBe(200);
    const row = db.tables.conversations.find((c) => c.id === "waiting")!;
    expect(row).toMatchObject({ assigned_to_user_id: NISHA, ai_autonomy: "off" });
    expect((row.meta as Record<string, unknown>).needs_human).toBeUndefined();

    expect((await chatRoute(req(), p("waiting"))).status).toBe(200);
    expect((await messagesRoute(req(), p("waiting"))).status).toBe(200);
    let ids = ((await (await listRoute(req("http://t/x?status=all"))).json()).data as { id: string }[]).map((c) => c.id);
    expect(ids).toContain("waiting");

    Object.assign(row, owned(RAM));
    expect((await chatRoute(req(), p("waiting"))).status).toBe(403);
    expect((await messagesRoute(req(), p("waiting"))).status).toBe(403);
    ids = ((await (await listRoute(req("http://t/x?status=all"))).json()).data as { id: string }[]).map((c) => c.id);
    expect(ids).not.toContain("waiting");
  });
});

describe("Accept", () => {
  it("two people at once: exactly one owner, the other is told who has it", async () => {
    const auths = [NISHA, RAM].map((id) => ({ userId: id, email: "x", tenantId: T, role: "staff", branchId: null, permissions: resolvePermissions("staff" as UserRole, null) }));
    let i = 0;
    state.auth = null;
    const mod = await import("@/lib/api/auth");
    vi.spyOn(mod, "authenticateRequest").mockImplementation(async () => auths[i++] as never);
    const res = await Promise.all([claimRoute(req(), p("waiting-no-lead")), claimRoute(req(), p("waiting-no-lead"))]);
    vi.mocked(mod.authenticateRequest).mockRestore?.();
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    const loser = await res.find((r) => r.status === 409)!.json();
    expect(loser.error.code).toBe("ALREADY_ACCEPTED");
    expect(loser.error.message).toMatch(/(Ram|Nisha) is already handling this chat\./);
  });

  it("a click that arrives after a teammate won a waiting chat hears who won, not 'not found'", async () => {
    as(RAM, "staff" as UserRole);
    expect((await claimRoute(req(), p("waiting-no-lead"))).status).toBe(200);
    as(NISHA, "staff" as UserRole);
    const res = await claimRoute(req(), p("waiting-no-lead"));
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toBe("Ram is already handling this chat.");
  });

  it("but a request from over a day ago no longer opens that door: 404", async () => {
    const row = db.tables.conversations.find((c) => c.id === "theirs")!;
    row.meta = { wa_request: { at: new Date(Date.now() - 25 * 3600_000).toISOString(), state: "accepted" } };
    expect((await claimRoute(req(), p("theirs"))).status).toBe(404);
  });
});

describe("only the owner replies", () => {
  const attempts = {
    "a message": () => replyRoute(req("http://t/x", { content: "hi" }), p("theirs")),
    "a retry": () => replyRoute(req("http://t/x", { retry_message_id: "x" }), p("theirs")),
    "an approved draft, through messages": () => replyRoute(req("http://t/x", { approve_draft_id: "draft-theirs" }), p("theirs")),
    "an approved draft, through draft": () => draftRoute(req("http://t/x", { draft_message_id: "draft-theirs" }), p("theirs")),
    "a template": () => replyRoute(req("http://t/x", { template: { name: "offer", language: "en" } }), p("theirs")),
  };
  it.each(Object.keys(attempts))("not even an admin can send %s into a teammate's chat", async (name) => {
    as(ADMIN, "admin");
    const res = await attempts[name as keyof typeof attempts]();
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("NOT_CHAT_OWNER");
    expect(sendMessage).not.toHaveBeenCalled();
  });
  it("nobody can reply before someone accepts", async () => {
    const res = await replyRoute(req("http://t/x", { content: "hi" }), p("waiting"));
    expect(res.status).toBe(403);
    expect(sendMessage).not.toHaveBeenCalled();
  });
  it("the owner can", async () => {
    expect((await replyRoute(req("http://t/x", { content: "hi" }), p("mine"))).status).toBe(200);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });
  it("the owner is changed only through Accept and Hand over", async () => {
    as(ADMIN, "admin");
    const res = await patchRoute(req("http://t/x", { assigned_to_user_id: NISHA, assignee_type: "human" }), p("theirs"));
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toBe("Use Accept or Hand over to change who handles a WhatsApp chat.");
  });
});

describe("switch off: as it was before", () => {
  it("anyone who could reply still can, with no Accept", async () => {
    as(ADMIN, "admin");
    expect((await replyRoute(req("http://t/x", { content: "hi" }), p("off-mine"))).status).toBe(200);
  });
  it("owning a chat gives no access to it", async () => {
    expect((await chatRoute(req(), p("off-mine"))).status).toBe(403);
  });
  it("there is nothing to accept or hand over", async () => {
    as(ADMIN, "admin");
    expect((await (await claimRoute(req(), p("off-waiting"))).json()).error.code).toBe("NOT_CLAIMABLE");
    expect((await (await handoverRoute(req("http://t/x", { to_user_id: NISHA }), p("off-mine"))).json()).error.code).toBe("NOT_CLAIMABLE");
  });
  it("an admin still assigns through PATCH", async () => {
    as(ADMIN, "admin");
    const res = await patchRoute(req("http://t/x", { assigned_to_user_id: RAM, assignee_type: "human" }), p("off-waiting"));
    expect(res.status).toBe(200);
    expect(db.tables.conversations.find((c) => c.id === "off-waiting")).toMatchObject({ assigned_to_user_id: RAM });
  });
  it("someone who can see the lead still sees the chat", async () => {
    as(RAM, "staff" as UserRole);
    expect((await chatRoute(req(), p("off-waiting"))).status).toBe(200);
  });
});

// EDGEX-308: the tenant's "everyone with the Inbox sees every WhatsApp chat" setting.
describe("every WhatsApp chat setting", () => {
  const EVERY = ["waiting", "waiting-no-lead", "mine", "theirs", "ordinary", "ordinary-no-lead", "closed-waiting"];
  const set = (tenant: Record<string, unknown> | null) => {
    db.tables.tenants = tenant ? [{ id: T, ...tenant }] : [];
  };
  const turnOn = () => set({ inbox_mask_contacts: true, inbox_all_whatsapp: true });
  const listed = async () => ((await (await listRoute(req("http://t/x?status=all&limit=100"))).json()).data as { id: string }[]).map((c) => c.id).sort();
  const onPage = async () => {
    const el = (await InboxPage()) as { props: { children: { props: { initialConversations: { id: string }[] } } } };
    return el.props.children.props.initialConversations.map((c) => c.id).sort();
  };
  const open = EVERY.filter((id) => id !== "closed-waiting");

  it("on: list, page, chat and messages open every chat on a must-accept channel, and nothing else", async () => {
    turnOn();
    expect(await listed()).toEqual([...EVERY].sort());
    expect(await onPage()).toEqual([...open].sort());
    for (const id of ALL) {
      const may = EVERY.includes(id);
      for (const route of [chatRoute, messagesRoute, templatesRoute]) {
        const res = await route(req(), p(id));
        if (may) expect(res.status, id).toBe(200);
        else expect([403, 404], id).toContain(res.status);
      }
    }
  });

  it.each([
    ["off", { inbox_mask_contacts: true, inbox_all_whatsapp: false }],
    ["on with masking off", { inbox_mask_contacts: false, inbox_all_whatsapp: true }],
    ["on with the tenant row missing", null],
  ])("%s: as before", async (_name, tenant) => {
    set(tenant);
    expect(await listed()).toEqual([...MAY].sort());
    expect((await chatRoute(req(), p("theirs"))).status).toBe(403);
    expect((await messagesRoute(req(), p("ordinary"))).status).toBe(403);
  });

  it.each([
    ["branch", { inboxBlocked: true }],
    ["position", { allowedNavKeys: new Set(["/leads"]) }],
  ])("on, but the person's %s blocks the Inbox: nothing", async (_name, blocked) => {
    turnOn();
    const auth = state.auth as AuthContext;
    state.auth = { ...auth, permissions: { ...auth.permissions, ...blocked } };
    expect(await listed()).toEqual([]);
    expect((await chatRoute(req(), p("theirs"))).status).toBe(403);
    expect((await messagesRoute(req(), p("ordinary"))).status).toBe(403);
  });

  it.each(["theirs", "ordinary"])("on: a reader of %s sees masked details and no lead, and can change nothing", async (id) => {
    turnOn();
    const row = db.tables.conversations.find((c) => c.id === id)!;
    row.leads = { id: "lead-of-ram", first_name: "Secret", email: "s@x.co", phone: "123" };
    const before = { ...row };

    const { data } = await (await chatRoute(req(), p(id))).json();
    expect(data).toMatchObject({ leads: null, lead_id: null });
    expect(JSON.stringify(data)).not.toContain("9800000000");

    const refused = [
      await replyRoute(req("http://t/x", { content: "hi" }), p(id)),
      await draftRoute(req("http://t/x", { draft_message_id: `draft-${id}` }), p(id)),
      await convertRoute(req("http://t/x", {}), p(id)),
      await patchRoute(req("http://t/x", { status: "closed" }), p(id)),
      await giveBackRoute(req("http://t/x", {}), p(id)),
      await attachmentRoute(req(`http://t/x?messageId=file-${id}&path=${encodeURIComponent(`p/${id}.jpg`)}`), p(id)),
    ];
    expect(refused.map((r) => r.status)).toEqual(refused.map(() => 403));
    const handover = await handoverRoute(req("http://t/x", { to_user_id: NISHA }), p(id));
    expect(handover.status).toBe(id === "theirs" ? 403 : 409);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(row).toEqual(before);
  });

  it("on: a chat nobody holds can be accepted, which gives its files; a held one says who has it", async () => {
    turnOn();
    expect((await claimRoute(req(), p("ordinary"))).status).toBe(200);
    const file = await attachmentRoute(req(`http://t/x?messageId=file-ordinary&path=${encodeURIComponent("p/ordinary.jpg")}`), p("ordinary"));
    expect(file.status).toBe(200);
    expect((await claimRoute(req(), p("theirs"))).status).toBe(409);
  });

  it("the pop-up and the alerts reach the same people with the setting on and off", async () => {
    const told = async () => ({
      popup: ((await (await popupRoute()).json()).data as { id: string }[]).map((c) => c.id).sort(),
      alerts: await Promise.all(
        db.tables.conversations.filter((c) => c.tenant_id === T).map((c) =>
          resolveInboundRecipients(state.db as never, {
            tenantId: T, provider: "whatsapp", assigneeType: c.assignee_type as string, assignedToUserId: c.assigned_to_user_id as string | null, leadId: c.lead_id as string | null,
          }),
        ),
      ),
    });
    const off = await told();
    turnOn();
    expect(await told()).toEqual(off);
  });
});
