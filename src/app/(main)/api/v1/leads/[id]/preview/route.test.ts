import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

// Read-only record-preview payload: education only, same visibility as applications-readiness, no DB (all mocked).

const state = vi.hoisted(() => ({
  authed: true,
  industry: "education_consultancy",
  lead: { id: "lead-1", assigned_to: "someone-else", branch_id: null, form_config_id: null, intake_source: "manual_entry", city: "Kathmandu", created_at: "2026-10-10T00:00:00Z", pre_app_fee_status: "paid", intake_term: null, custom_fields: {} } as Record<string, unknown> | null,
  restricted: false,
  collaborator: false,
  tables: {} as Record<string, { data: unknown; count?: number; error?: { message: string } | null }>,
  eqCalls: [] as Array<[string, string, unknown]>,
}));

vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: vi.fn(async () =>
    state.authed ? { userId: "user-1", tenantId: "tenant-1", role: "member", industryId: state.industry, branchId: null, permissions: {} } : null),
}));
// Access is canViewLead (same rule as the lead page): restricted → only a collaborator gets through.
vi.mock("@/lib/ai/tools/universal/lib/lead-visibility", () => ({ canViewLead: async () => !state.restricted || state.collaborator }));
vi.mock("@/lib/leads/applications-readiness", async (orig) => {
  const actual = await orig<typeof import("@/lib/leads/applications-readiness")>();
  return { ...actual, checkApplicationsReadiness: vi.fn(async () => ({ ready: false, missing: ["Processing fee", "Basic info (Passport Number)", "Consent signed"] })) };
});
vi.mock("@/lib/supabase/queries", () => ({ resolveUserNames: async () => new Map([["user-1", "Binod Rai"], ["user-2", "Sita Lama"]]) }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => ({}) }));
const scoped = vi.hoisted(() => ({ from: null as unknown as (t: string) => unknown }));
vi.mock("@/lib/supabase/scoped", () => ({
  scopedClient: async () => ({ fromGlobal: (t: string) => scoped.from(t), from: (t: string) => scoped.from(t) }),
}));
scoped.from = (table: string) => {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "neq", "is", "in", "order", "limit"]) b[m] = () => b;
      b.eq = (col: string, val: unknown) => { state.eqCalls.push([table, col, val]); return b; };
      const result = () => (table === "leads" ? { data: state.lead, error: null } : { data: state.tables[table]?.data ?? null, count: state.tables[table]?.count, error: state.tables[table]?.error ?? null });
      b.maybeSingle = async () => result();
      b.then = (res: (v: unknown) => unknown) => Promise.resolve(result()).then(res);
      return b;
};

const call = async () => {
  const { GET } = await import("./route");
  return GET({ nextUrl: new URL("http://x/api/v1/leads/lead-1/preview") } as unknown as NextRequest, { params: Promise.resolve({ id: "lead-1" }) });
};

describe("GET /api/v1/leads/:id/preview", () => {
  beforeEach(() => {
    state.authed = true;
    state.industry = "education_consultancy";
    state.restricted = false;
    state.collaborator = false;
    state.eqCalls = [];
    state.lead = { id: "lead-1", assigned_to: "someone-else", branch_id: null, form_config_id: null, intake_source: "manual_entry", city: "Kathmandu", created_at: "2026-10-10T00:00:00Z", pre_app_fee_status: "paid", intake_term: null, custom_fields: {} };
    state.tables = {
      tasks: { data: [{ id: "t1", title: "Call", due_date: "2026-11-12", assignee_id: "user-1" }], count: 2 },
      lead_notes: { data: [{ id: "n1", content: "hello", user_id: "user-1", user_email: "a@b.c", created_at: "2026-11-08T00:00:00Z" }], count: 3 },
      lead_activities: { data: [{ id: "a1", user_id: "user-1", activity_type: "call", subject: "wants Feb", description: null, email_subject: null, created_at: "2026-11-08T10:00:00Z" }] },
      audit_logs: { data: [] },
      applications: { data: [], count: 0 },
    };
  });

  it("401 without a session", async () => {
    state.authed = false;
    expect((await call()).status).toBe(401);
  });

  it("403 for a non-education tenant", async () => {
    state.industry = "it_agency";
    expect((await call()).status).toBe(403);
  });

  it("404 for a counsellor who can't see the lead", async () => {
    state.restricted = true;
    expect((await call()).status).toBe(404);
  });

  it("200 for a restricted user who is a collaborator", async () => {
    state.restricted = true;
    state.collaborator = true;
    expect((await call()).status).toBe(200);
  });

  it("404 when the lead doesn't exist in the tenant", async () => {
    state.lead = null;
    expect((await call()).status).toBe(404);
  });

  it("200 with the payload shape", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.tasks.open_count).toBe(2);
    expect(data.tasks.items[0]).toMatchObject({ title: "Call", assignee_name: "Binod Rai" });
    expect(data.notes.count).toBe(3);
    expect(data.notes.latest).toMatchObject({ content: "hello", author_name: "Binod Rai" });
    expect(data.last_touch).toMatchObject({ kind: "call", who_name: "Binod Rai" });
    expect(data.readiness.items).toEqual(["Pre-app fee", "Passport number", "Signed consent"]);
    expect(data.applications.count).toBe(0);
    expect(data.activity.map((a: { id: string }) => a.id)).toEqual(["a-a1", "n-n1", "created-synthetic"])
    expect(data.activity.at(-1)).toMatchObject({ kind: "created", verb: "created", source: "Lead", object: "· Source: Manual Entry · Added by: not recorded" });
    expect(data).toHaveProperty("source_name");
    expect(data).toHaveProperty("branch_name");
  });

  describe("leads made from a chat (EDGEX-315)", () => {
    const made = (id: string, source: string | null, day: number, user_id: string | null) => ({
      id, action: "lead.created", entity_type: "lead", user_id, created_at: `2026-10-${day}T00:00:00Z`,
      changes: source ? { source: { old: null, new: source } } : { created_via: { old: null, new: "manual" } },
    });
    const lines = async (rows: ReturnType<typeof made>[]) => {
      state.tables.audit_logs = { data: rows };
      const { data } = await (await call()).json();
      return (data.activity as Array<{ kind: string; actor_name: string | null; source: string | null; verb: string; object: string | null }>)
        .filter((a) => a.kind === "created").map((a) => `${a.actor_name ?? a.source} ${a.verb} ${a.object ?? ""}`.trim());
    };

    it("names the chat on the preview too", async () => {
      expect(await lines([made("w", "whatsapp_chat", 10, "user-1")])).toEqual(["Binod Rai created the lead from WhatsApp message · Source: Manual Entry"]);
      expect(await lines([made("w", "website_chat", 10, null)])).toEqual(["Lead created from website chat · Source: Manual Entry"]);
    });

    it.each([
      ["typed first, WhatsApp by another person later", [10, "user-1"], [11, "user-2"], "Binod Rai created the lead manually"],
      ["WhatsApp by another person first, typed later", [11, "user-1"], [10, "user-2"], "Sita Lama created the lead from WhatsApp message"],
      ["typed first, WhatsApp by nobody later", [10, "user-1"], [11, null], "Binod Rai created the lead manually"],
      ["WhatsApp by nobody first, typed later", [11, "user-1"], [10, null], "Binod Rai created the lead manually"],
    ] as const)("merged lead, %s: one line, person and 'how' from the same row", async (_name, typed, chat, expected) => {
      const rows = [made("m", null, typed[0], typed[1]), made("w", "whatsapp_chat", chat[0], chat[1])];
      expect(await lines(rows)).toEqual([`${expected} · Source: Manual Entry`]);
      expect(await lines([...rows].reverse())).toEqual([`${expected} · Source: Manual Entry`]);
    });
  });

  describe("who added the lead (EDGEX-282)", () => {
    const creation = (data: { activity: Array<{ kind: string; source: string | null; verb: string; object: string | null }> }) => {
      const e = data.activity.find((a) => a.kind === "created")!;
      return `${e.source} ${e.verb} ${e.object ?? ""}`.trim();
    };
    const withLead = (o: Record<string, unknown>) => { state.lead = { ...(state.lead as Record<string, unknown>), ...o }; };

    it("nobody recorded: 'Lead created · Source: Referral · Added by: not recorded', never 'Referral created'", async () => {
      withLead({ intake_source: "referral" });
      const { data } = await (await call()).json();
      expect(creation(data)).toBe("Lead created · Source: Referral · Added by: not recorded");
      expect(JSON.stringify(data.activity)).not.toContain("Referral created");
    });

    it("a check-in referral shows 'Referred by', not 'Campaign'", async () => {
      withLead({ intake_source: "referral", intake_medium: "check_in", intake_campaign: "Ram Sharma" });
      const { data } = await (await call()).json();
      expect(creation(data)).toBe("Lead created · Source: Referral · Referred by: Ram Sharma · Channel: Check in · Added by: not recorded");
    });

    it("a referral that is not a check-in keeps 'Campaign'", async () => {
      withLead({ intake_source: "referral", intake_medium: "paid", intake_campaign: "Spring promo" });
      const { data } = await (await call()).json();
      expect(creation(data)).toContain("Campaign: Spring promo");
      expect(creation(data)).not.toContain("Referred by");
    });

    it("a failed audit query: no 'Added by' (we did not really look)", async () => {
      withLead({ intake_source: "referral" });
      state.tables.audit_logs = { data: null, error: { message: "boom" } };
      const { data } = await (await call()).json();
      expect(creation(data)).toBe("Lead created · Source: Referral");
    });
  });

  describe("affiliate", () => {
    it("names the affiliate from the register on the payload and on the creation line", async () => {
      state.lead = { ...(state.lead as Record<string, unknown>), ref_code: "RAM01" };
      state.tables.affiliates = { data: { name: "Ram Traders" } };
      const { data } = await (await call()).json();
      expect(data.affiliate).toBe("Ram Traders (RAM01)");
      expect(data.activity.find((a: { kind: string }) => a.kind === "created").object).toContain("Affiliate: Ram Traders (RAM01)");
    });

    it("shows the bare code when the register does not know it", async () => {
      state.lead = { ...(state.lead as Record<string, unknown>), ref_code: "ZZZ99" };
      state.tables.affiliates = { data: null };
      const { data } = await (await call()).json();
      expect(data.affiliate).toBe("ZZZ99");
      expect(data.activity.find((a: { kind: string }) => a.kind === "created").object).toContain("Affiliate: ZZZ99");
    });

    it("a lead with no ref code has no affiliate and an unchanged creation line", async () => {
      state.tables.affiliates = { data: { name: "Ram Traders" } };
      const { data } = await (await call()).json();
      expect(data.affiliate).toBeNull();
      expect(JSON.stringify(data.activity)).not.toContain("Affiliate");
    });

    it("a blank ref code counts as none", async () => {
      state.lead = { ...(state.lead as Record<string, unknown>), ref_code: "   " };
      const { data } = await (await call()).json();
      expect(data.affiliate).toBeNull();
    });
  });

  describe("affiliate from custom_fields (website leads)", () => {
    const withCf = (cf: Record<string, unknown>, ref_code: unknown = null) => {
      state.lead = { ...(state.lead as Record<string, unknown>), ref_code, custom_fields: cf };
    };

    it("falls back to custom_fields.ref_code when the column is empty", async () => {
      withCf({ ref_code: "RAM01" });
      state.tables.affiliates = { data: null };
      const { data } = await (await call()).json();
      expect(data.affiliate).toBe("RAM01");
    });

    it("the column wins over custom_fields.ref_code", async () => {
      withCf({ ref_code: "FROMCF" }, "FROMCOL");
      state.tables.affiliates = { data: null };
      const { data } = await (await call()).json();
      expect(data.affiliate).toBe("FROMCOL");
    });

    it("name precedence: the register first", async () => {
      withCf({ ref_code: "RAM01", affiliate_name: "Name From Website" });
      state.tables.affiliates = { data: { name: "Ram Traders" } };
      expect((await (await call()).json()).data.affiliate).toBe("Ram Traders (RAM01)");
    });

    it("name precedence: then custom_fields.affiliate_name when the register does not know the code", async () => {
      withCf({ ref_code: "RAM01", affiliate_name: "Name From Website" });
      state.tables.affiliates = { data: null };
      expect((await (await call()).json()).data.affiliate).toBe("Name From Website (RAM01)");
    });

    it("name precedence: then the bare code", async () => {
      withCf({ ref_code: "RAM01", affiliate_name: "  " });
      state.tables.affiliates = { data: null };
      expect((await (await call()).json()).data.affiliate).toBe("RAM01");
    });

    it("non-string ref_code / affiliate_name in custom_fields are ignored", async () => {
      withCf({ ref_code: 123, affiliate_name: { x: 1 } });
      state.tables.affiliates = { data: { name: "Ram Traders" } };
      expect((await (await call()).json()).data.affiliate).toBeNull();
    });

    it("looks the code up uppercased, so a lowercase code on the lead finds the register's uppercase one", async () => {
      withCf({ ref_code: "ram01" });
      state.tables.affiliates = { data: { name: "Ram Traders" } };
      const { data } = await (await call()).json();
      expect(state.eqCalls).toContainEqual(["affiliates", "ref_code", "RAM01"]);
      expect(data.affiliate).toBe("Ram Traders (ram01)");
    });
  });

  describe("heard from", () => {
    const withCf = (cf: Record<string, unknown>) => { state.lead = { ...(state.lead as Record<string, unknown>), custom_fields: cf }; };
    const creationLine = (data: { activity: Array<{ kind: string; object: string | null }> }) => data.activity.find((a) => a.kind === "created")?.object ?? "";

    it("passes the website's hear_about answer through, worded, on the payload and the creation line (after Source, before Affiliate)", async () => {
      withCf({ hear_about: "Student referral: Ram Sharma", ref_code: "RAM01" });
      state.tables.affiliates = { data: { name: "Ram Traders" } };
      const { data } = await (await call()).json();
      expect(data.heard_from).toBe("Student referral (Ram Sharma)");
      const line = creationLine(data);
      expect(line).toContain("Heard from: Student referral (Ram Sharma) · Affiliate: Ram Traders (RAM01)");
      expect(line.indexOf("Heard from")).toBeLessThan(line.indexOf("Affiliate"));
    });

    it("a bare answer stays bare", async () => {
      withCf({ hear_about: "Seminar / Event" });
      const { data } = await (await call()).json();
      expect(data.heard_from).toBe("Seminar / Event");
      expect(creationLine(data)).toContain("Heard from: Seminar / Event");
    });

    it("no hear_about (missing, blank or not a string): heard_from is null and the line has no 'Heard from'", async () => {
      for (const cf of [{}, { hear_about: "  " }, { hear_about: 5 }]) {
        withCf(cf);
        const { data } = await (await call()).json();
        expect(data.heard_from).toBeNull();
        expect(JSON.stringify(data.activity)).not.toContain("Heard from");
      }
    });
  });
});
