// DB-backed (same pattern as chat-signals.db.test.ts): EDGEX-307, chats follow a merged lead, and a dead lead gets no alert.
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { requireLocalDbInCi } from "@/lib/test-support/require-db-in-ci";

vi.mock("@/lib/api/audit", () => ({ createAuditLog: vi.fn(async () => {}), emitEvent: vi.fn(async () => {}) }));
vi.mock("@/lib/notifications", () => ({
  upsertThreadNotification: vi.fn(async () => {}),
  getTenantAdminRecipients: vi.fn(async () => ["admin-1"]),
  NotificationTypes: { LEAD_CREATED: "lead.created" },
}));
vi.mock("@/lib/inbox/claim", () => ({
  channelAcceptRequired: async () => false,
  listInboxMemberIds: async () => ["counselor-1", "admin-1"],
  ownerOf: () => null,
}));

import { mergeLeads, undoMerge } from "./merge";
import { resolveInboundRecipients } from "@/lib/inbox/inbound-recipients";

const SERVICE_ROLE_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";
const db = createClient("http://127.0.0.1:54321", SERVICE_ROLE_KEY, { auth: { persistSession: false } });

let available = false;
let tenantId = "";
let channelId = "";
let pipeline: { id: string; stage: string };
const leadIds: string[] = [];

async function makeLead() {
  const { data, error } = await db
    .from("leads")
    .insert({ tenant_id: tenantId, pipeline_id: pipeline.id, stage_id: pipeline.stage, first_name: "Merge", is_final: true })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  leadIds.push(data.id);
  return data.id as string;
}

async function makeChat(leadId: string) {
  const { data, error } = await db
    .from("conversations")
    .insert({ tenant_id: tenantId, channel_id: channelId, provider: "whatsapp", external_contact_id: `test-${crypto.randomUUID()}`, lead_id: leadId })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return data.id as string;
}

const leadOf = async (chatId: string) => (await db.from("conversations").select("lead_id").eq("id", chatId).single()).data!.lead_id;

beforeAll(async () => {
  try {
    const stage = await db.from("pipeline_stages").select("id, pipeline_id, tenant_id").limit(1).single();
    if (stage.error) return;
    tenantId = stage.data.tenant_id;
    pipeline = { id: stage.data.pipeline_id, stage: stage.data.id };
    const channel = await db
      .from("inbox_channels")
      .insert({ tenant_id: tenantId, provider: "whatsapp", external_account_id: `test-merge-${crypto.randomUUID()}`, display_name: "Merge test", status: "active" })
      .select("id")
      .single();
    if (channel.error) throw new Error(channel.error.message);
    channelId = channel.data.id;
    available = true;
  } catch {
    // Local Supabase stack not running.
  }
}, 20000);

beforeAll(() => requireLocalDbInCi(available, "merge with inbox chats"));

afterAll(async () => {
  if (!available) return;
  await db.from("conversations").delete().eq("channel_id", channelId);
  await db.from("inbox_channels").delete().eq("id", channelId);
  if (leadIds.length) {
    await db.from("lead_merges").delete().in("canonical_id", leadIds);
    await db.from("lead_submissions").delete().in("lead_id", leadIds);
    await db.from("leads").delete().in("id", leadIds);
  }
});

describe("merging a lead that has chats", () => {
  it("moves them to the surviving lead; undo moves back only those still there", async (ctx) => {
    if (!available) return ctx.skip();
    const [kept, absorbed, other] = [await makeLead(), await makeLead(), await makeLead()];
    const stays = await makeChat(absorbed);
    const relinked = await makeChat(absorbed);
    const { mergeId } = await mergeLeads(db, { tenantId, canonicalId: kept, absorbedId: absorbed, mergedBy: null, source: "manual" });
    expect(await leadOf(stays)).toBe(kept);
    expect(await leadOf(relinked)).toBe(kept);

    await db.from("conversations").update({ lead_id: other }).eq("id", relinked);
    await undoMerge(db, mergeId, tenantId);
    expect(await leadOf(stays)).toBe(absorbed);
    expect(await leadOf(relinked)).toBe(other);
  });

  it("a deleted lead's counselor gets no alert; the admins do", async (ctx) => {
    if (!available) return ctx.skip();
    const lead = await makeLead();
    const { data: member } = await db.from("tenant_users").select("user_id").eq("tenant_id", tenantId).limit(1).single();
    await db.from("leads").update({ assigned_to: member!.user_id, deleted_at: new Date().toISOString() }).eq("id", lead);
    const out = await resolveInboundRecipients(db, { tenantId, provider: "whatsapp", assigneeType: "unassigned", assignedToUserId: null, leadId: lead });
    expect(out.userIds).toEqual(["admin-1"]);
  });
});

describe("merging keeps the further lead's work (EDGEX-323)", () => {
  it("moves stage, profile and consent to the kept lead, and undo puts them back", async (ctx) => {
    if (!available) return ctx.skip();
    const [kept, absorbed] = [await makeLead(), await makeLead()];
    const slug = `merge-test-${crypto.randomUUID()}`;
    const { data: list, error: listErr } = await db
      .from("lead_lists")
      .insert({ tenant_id: tenantId, name: slug, slug, sort_order: 90 })
      .select("id")
      .single();
    if (listErr) throw new Error(listErr.message);
    const { error: updateErr } = await db.from("leads").update({ list_id: list.id, city: "Pokhara" }).eq("id", absorbed);
    if (updateErr) throw new Error(updateErr.message);
    const { data: consent, error: consentErr } = await db
      .from("lead_consents")
      .insert({ tenant_id: tenantId, lead_id: absorbed, status: "signed" })
      .select("id")
      .single();
    if (consentErr) throw new Error(consentErr.message);
    const stateOf = async () => ({
      lead: (await db.from("leads").select("list_id, city, deleted_at").eq("id", kept).single()).data!,
      consentOn: (await db.from("lead_consents").select("lead_id").eq("id", consent.id).single()).data!.lead_id,
    });

    const { mergeId } = await mergeLeads(db, { tenantId, canonicalId: kept, absorbedId: absorbed, mergedBy: null, source: "manual" });
    expect(await stateOf()).toEqual({ lead: { list_id: list.id, city: "Pokhara", deleted_at: null }, consentOn: kept });

    await undoMerge(db, mergeId, tenantId);
    expect(await stateOf()).toEqual({ lead: { list_id: null, city: null, deleted_at: null }, consentOn: absorbed });

    await db.from("lead_consents").delete().eq("id", consent.id);
    await db.from("leads").update({ list_id: null }).eq("id", absorbed);
    await db.from("lead_lists").delete().eq("id", list.id);
  });
});

describe("merging two leads in the same class (EDGEX-327)", () => {
  it("keeps the payment and attendance, and undo gives them back", async (ctx) => {
    if (!available) return ctx.skip();
    const ok = <T,>({ data, error }: { data: T; error: { message: string } | null }) => {
      if (error) throw new Error(error.message);
      return data as NonNullable<T>;
    };
    const [kept, absorbed] = [await makeLead(), await makeLead()];
    const cls = ok(await db.from("classes").insert({ tenant_id: tenantId, name: `merge-test-${crypto.randomUUID()}` }).select("id").single());
    const enroll = async (lead_id: string, extra: object) =>
      ok(await db.from("class_enrollments").insert({ tenant_id: tenantId, class_id: cls.id, lead_id, ...extra }).select("id").single()).id;
    const k = await enroll(kept, {});
    const h = await enroll(absorbed, { fee_paid: true, fee_amount: 900, notes: "paid at desk" });
    const day = ok(
      await db.from("class_attendance").insert({ tenant_id: tenantId, enrollment_id: h, session_date: "2026-01-02", status: "present" }).select("id").single(),
    );
    const stateOf = async () => ({
      kept: ok(await db.from("class_enrollments").select("fee_paid, fee_amount, notes").eq("id", k).single()),
      attendanceOn: ok(await db.from("class_attendance").select("enrollment_id").eq("id", day.id).single()).enrollment_id,
    });

    const { mergeId } = await mergeLeads(db, { tenantId, canonicalId: kept, absorbedId: absorbed, mergedBy: null, source: "manual" });
    expect(await stateOf()).toEqual({ kept: { fee_paid: true, fee_amount: 900, notes: "paid at desk" }, attendanceOn: k });

    await undoMerge(db, mergeId, tenantId);
    expect(await stateOf()).toEqual({ kept: { fee_paid: false, fee_amount: null, notes: null }, attendanceOn: h });

    ok(await db.from("classes").delete().eq("id", cls.id)); // enrollments and attendance go with it
  });
});
