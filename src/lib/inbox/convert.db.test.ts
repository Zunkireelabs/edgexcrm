// DB-backed (same pattern as merge-conversations.db.test.ts): EDGEX-307, what mocks can't show about "Convert to lead".
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { requireLocalDbInCi } from "@/lib/test-support/require-db-in-ci";

const sideEffects = vi.hoisted(() => vi.fn());
vi.mock("@/lib/leads/new-lead-side-effects", () => ({ runNewLeadSideEffects: sideEffects, enterIntakeStage: vi.fn() }));

import { convertConversation } from "./convert";

const SERVICE_ROLE_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";
const db = createClient("http://127.0.0.1:54321", SERVICE_ROLE_KEY, { auth: { persistSession: false } });

let available = false;
let tenantId = "";
let channelId = "";
const chats: string[] = [];
const leads = new Set<string>();
const phones: string[] = [];

const newPhone = () => {
  const p = `+977-98${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
  phones.push(p);
  return p;
};

async function makeChat(over: Record<string, unknown> = {}) {
  const { data, error } = await db
    .from("conversations")
    .insert({ tenant_id: tenantId, channel_id: channelId, provider: "whatsapp", external_contact_id: `test-${crypto.randomUUID()}`, contact_display_name: "Convert Test", contact_phone: newPhone(), ...over })
    .select("id, lead_id, provider, contact_display_name, contact_phone, meta")
    .single();
  if (error) throw new Error(error.message);
  chats.push(data.id);
  return data;
}

const reread = async (id: string) => (await db.from("conversations").select("id, lead_id, provider, contact_display_name, contact_phone, meta").eq("id", id).single()).data!;

async function convert(chat: Awaited<ReturnType<typeof makeChat>>) {
  const out = await convertConversation(db as never, { tenantId, industryId: "education_consultancy", actorId: "staff-1", conv: chat });
  if (!out) throw new Error("convert failed");
  leads.add(out.leadId);
  return out;
}

const kill = (id: string) => db.from("leads").update({ deleted_at: new Date().toISOString() }).eq("id", id);

beforeAll(async () => {
  try {
    const pipeline = await db.from("pipelines").select("tenant_id").eq("is_default", true).limit(1).single();
    if (pipeline.error) return;
    tenantId = pipeline.data.tenant_id;
    const channel = await db
      .from("inbox_channels")
      .insert({ tenant_id: tenantId, provider: "whatsapp", external_account_id: `test-convert-${crypto.randomUUID()}`, display_name: "Convert test", status: "active" })
      .select("id")
      .single();
    if (channel.error) throw new Error(channel.error.message);
    channelId = channel.data.id;
    available = true;
  } catch {
    // Local Supabase stack not running.
  }
}, 20000);

beforeAll(() => requireLocalDbInCi(available, "convert a chat to a lead"));

afterAll(async () => {
  if (!available) return;
  await db.from("conversations").delete().eq("channel_id", channelId);
  await db.from("inbox_channels").delete().eq("id", channelId);
  if (leads.size) await db.from("leads").delete().in("id", [...leads]);
});

describe("convertConversation", () => {
  it("two clicks at once create one lead, with the staff member on the audit and branch membership", async (ctx) => {
    if (!available) return ctx.skip();
    sideEffects.mockClear();
    const chat = await makeChat();
    const [a, b] = await Promise.all([convert(chat), convert(chat)]);
    expect(a.leadId).toBe(b.leadId);
    expect((await reread(chat.id)).lead_id).toBe(a.leadId);
    expect(sideEffects).toHaveBeenCalledTimes(1);
    expect(sideEffects.mock.calls[0][1]).toMatchObject({ actorId: "staff-1", source: "WhatsApp / Chat" });
    const { data: lead } = await db.from("leads").select("phone, tags, branch_id").eq("id", a.leadId).single();
    expect(lead!.tags).toEqual(["student"]);
    if (lead!.branch_id) {
      const { data: rows } = await db.from("lead_branches").select("branch_id").eq("lead_id", a.leadId);
      expect(rows).toEqual([{ branch_id: lead!.branch_id }]);
    }
    expect((await convert(await reread(chat.id))).result).toBe("already_linked");
  });

  it("delete, convert, delete, convert makes a new lead each time, with or without the old link", async (ctx) => {
    if (!available) return ctx.skip();
    const chat = await makeChat();
    const seen = [(await convert(chat)).leadId];
    for (const clearLink of [false, false, true]) {
      await kill(seen[seen.length - 1]);
      if (clearLink) await db.from("conversations").update({ lead_id: null }).eq("id", chat.id);
      const out = await convert(await reread(chat.id));
      expect(out.result).toBe("created");
      expect(seen).not.toContain(out.leadId);
      seen.push(out.leadId);
    }
  });

  it("a chat left on a lead merged twice is relinked to the last survivor", async (ctx) => {
    if (!available) return ctx.skip();
    const chat = await makeChat();
    const first = (await convert(chat)).leadId;
    const middle = (await convert(await makeChat())).leadId;
    const last = (await convert(await makeChat())).leadId;
    await db.from("leads").update({ deleted_at: new Date().toISOString(), merged_into: middle }).eq("id", first);
    await db.from("leads").update({ deleted_at: new Date().toISOString(), merged_into: last }).eq("id", middle);
    expect(await convert(await reread(chat.id))).toEqual({ result: "relinked", leadId: last });
  });

  it("links the only lead with the phone; with several and no email it creates one and flags them", async (ctx) => {
    if (!available) return ctx.skip();
    const phone = newPhone();
    const first = (await convert(await makeChat({ contact_phone: phone }))).leadId;
    const second = await makeChat({ contact_phone: phone });
    expect(await convert(second)).toEqual({ result: "matched", leadId: first });

    const { data: twin } = await db.from("leads").select("tenant_id, pipeline_id, stage_id, first_name, phone, is_final").eq("id", first).single();
    const copy = await db.from("leads").insert(twin!).select("id").single();
    if (copy.error) throw new Error(copy.error.message);
    leads.add(copy.data!.id);
    const out = await convert(await makeChat({ contact_phone: phone }));
    expect(out.result).toBe("created");
    const { data: flags } = await db.from("lead_duplicate_suggestions").select("suggested_lead_id").eq("lead_id", out.leadId);
    expect(flags!.map((f) => f.suggested_lead_id).sort()).toEqual([first, copy.data!.id].sort());
  });
});
