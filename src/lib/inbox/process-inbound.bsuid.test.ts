// EDGEX-276: one WhatsApp person = one chat, whether or not Meta sends the phone. Mocked DB, no local DB.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";

const createServiceClientMock = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: createServiceClientMock }));

const BS = "NP.1763000000000000001";
const PHONE = "9779812345678";
const ev = (id: string, over: Record<string, unknown>) => ({
  id, tenant_id: "t1", type: "inbox.inbound_received", status: "pending", attempts: 0,
  payload: { channel_id: "ch1", tenant_id: "t1", provider: "whatsapp", content_text: "hi", attachments: [], provider_message_id: `w-${id}`, ...over },
});
const withPhone = { external_contact_id: PHONE, contact_phone: `+${PHONE}`, contact_bsuid: BS };
const bsuidOnly = { external_contact_id: BS, contact_phone: null, contact_bsuid: BS };

async function run(fake: ReturnType<typeof fakeSupabase>, ids: string[]) {
  createServiceClientMock.mockResolvedValue(fake.db);
  const { processInboundEventsByIds } = await import("./process-inbound");
  for (const id of ids) await processInboundEventsByIds([id]);
}

beforeEach(() => vi.clearAllMocks());

describe("WhatsApp BSUID — one person, one chat", () => {
  it("BSUID-only first, then phone + BSUID → same chat, upgraded to the phone, lead link attempted", async () => {
    const fake = fakeSupabase({
      events: [ev("e1", bsuidOnly), ev("e2", withPhone)], conversations: [], messages: [],
      leads: [{ id: "L1", tenant_id: "t1", phone: "+977-9812345678", deleted_at: null, is_final: true }],
    });
    await run(fake, ["e1", "e2"]);
    expect(fake.tables.conversations).toHaveLength(1);
    expect(fake.tables.conversations[0]).toMatchObject({ external_contact_id: PHONE, contact_phone: `+${PHONE}`, meta: { wa_bsuid: BS } });
    expect(fake.tables.conversations[0].lead_id).toBe("L1"); // lead link attempted on the upgraded chat
    expect(fake.tables.messages).toHaveLength(2);
  });

  it("phone + BSUID first, then BSUID-only → same chat", async () => {
    const fake = fakeSupabase({ events: [ev("e1", withPhone), ev("e2", bsuidOnly)], conversations: [], messages: [] });
    await run(fake, ["e1", "e2"]);
    expect(fake.tables.conversations).toHaveLength(1);
    expect(fake.tables.conversations[0]).toMatchObject({ external_contact_id: PHONE, meta: { wa_bsuid: BS } });
    expect(fake.tables.messages).toHaveLength(2);
  });

  it("no BSUID on the event → today's behaviour: no second lookup, no meta written", async () => {
    const fake = fakeSupabase({ events: [ev("e1", { external_contact_id: PHONE, contact_phone: `+${PHONE}` })], conversations: [], messages: [] });
    await run(fake, ["e1"]);
    expect(fake.tables.conversations).toHaveLength(1);
    expect(fake.tables.conversations[0].meta).toBeUndefined();
    expect(fake.calls.filter((c) => c.table === "conversations" && c.filters.some((f) => f[0] === "or"))).toHaveLength(0);
  });

  it("adding wa_bsuid keeps the other meta keys", async () => {
    const fake = fakeSupabase({
      events: [ev("e1", withPhone)], messages: [],
      conversations: [{ id: "c1", tenant_id: "t1", channel_id: "ch1", external_contact_id: PHONE, unread_count: 0, assignee_type: "unassigned", ai_autonomy: "off", lead_id: "L9", meta: { contact_email: "a@b.co" } }],
    });
    await run(fake, ["e1"]);
    expect(fake.tables.conversations[0].meta).toEqual({ contact_email: "a@b.co", wa_bsuid: BS });
  });

  it("a unique conflict on the upgrade never throws; the message still lands on the found chat", async () => {
    const fake = fakeSupabase({
      events: [ev("e1", withPhone)], messages: [],
      conversations: [{ id: "c1", tenant_id: "t1", channel_id: "ch1", external_contact_id: BS, unread_count: 0, assignee_type: "unassigned", ai_autonomy: "off", lead_id: "L9", meta: null }],
    });
    const realFrom = fake.db.from;
    fake.db.from = (table: string) => {
      const q = realFrom(table) as Record<string, unknown>;
      if (table !== "conversations") return q as never;
      const realUpdate = q.update as (p: Record<string, unknown>) => unknown;
      q.update = (patch: Record<string, unknown>) => {
        if (patch.external_contact_id) return { eq: () => ({ eq: () => Promise.resolve({ error: { code: "23505", message: "dup" } }) }) };
        return realUpdate(patch);
      };
      return q as never;
    };
    await run(fake, ["e1"]);
    expect(fake.tables.messages).toHaveLength(1);
    expect(fake.tables.conversations).toHaveLength(1);
    expect(fake.tables.conversations[0].external_contact_id).toBe(BS);
  });
});
