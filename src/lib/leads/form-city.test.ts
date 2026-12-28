// EDGEX-305: a form's `city_name` answer fills the lead's City on both lead-creating routes.
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";
import type { FormConfig, Lead } from "@/types/database";

const TENANT = "11111111-1111-4111-8111-111111111111";
const state = { existing: null as Record<string, unknown> | null, inserts: [] as Record<string, unknown>[], updates: [] as Record<string, unknown>[] };

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/api/auth", () => ({ authenticateRequest: async () => null, getClientIp: () => "1.1.1.1" }));
vi.mock("@/lib/api/integration-auth", () => ({ authenticateIntegrationRequest: async () => ({ success: true, context: { tenantId: TENANT, integrationKeyId: "k" } }) }));
vi.mock("@/lib/api/integration-permissions", () => ({ requirePermission: () => null }));
vi.mock("@/lib/api/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }), INTEGRATION_LIMIT: {}, FORM_SUBMIT_LIMIT: {} }));
vi.mock("@/lib/logger", () => ({ createRequestLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }), logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/leads/branch-resolution", () => ({ resolveLeadBranch: async () => null, assignmentBranchTarget: async () => null, branchMoveOnAssignment: () => null, creationBranchForAssignee: async () => null }));
vi.mock("@/lib/leads/branch-membership", () => ({ syncOriginMembership: async () => {} }));
vi.mock("@/lib/leads/pipeline-resolution", () => ({ resolveLeadPipelineAndStage: async () => ({ ok: true, pipelineId: "p", stageId: "s", statusSlug: "new" }) }));
vi.mock("@/lib/leads/new-lead-side-effects", () => ({ enterIntakeStage: async () => {}, runNewLeadSideEffects: vi.fn() }));
vi.mock("@/lib/leads/revive-archived", () => ({ reviveArchivedLead: async () => ({ revived: false }) }));
vi.mock("@/lib/email/email-forward", () => ({ processEmailForwardRules: async () => {} }));
vi.mock("@/lib/email/form-autoresponder", () => ({ processFormAutoresponder: async () => {} }));
vi.mock("@/lib/sms/form-autoresponder", () => ({ processFormSmsAutoresponder: async () => {} }));
vi.mock("@/lib/notifications", () => ({ createNotificationsExcept: async () => {}, upsertThreadNotification: async () => {}, getTenantAdminRecipients: async () => [], NotificationTypes: {} }));
vi.mock("@/lib/leads/dedup", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/leads/dedup")>()),
  resolveLeadIdentity: async () => (state.existing ? { match: "email", existingLead: state.existing, phoneMatchLeadIds: [] } : { match: "none", existingLead: null, phoneMatchLeadIds: [] }),
  recordSubmission: async () => "sub-1",
  recordDuplicateSuggestions: async () => {},
  emitSubmissionAudit: async () => {},
  resolveFormName: async () => null,
  touchLastActivity: async () => {},
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({}),
  createServiceClient: async () => ({
    from(table: string) {
      const row = table === "tenants" ? { id: TENANT, industry_id: "it_agency", name: "T" }
        : table === "form_configs" ? { id: "f1", name: "F", steps: [], attribution: {} }
        : null;
      let inserted: Record<string, unknown> | null = null;
      const one = async () => ({ data: inserted ? { id: "lead-1", ...inserted } : row, error: null });
      const b: Record<string, unknown> = {
        insert: (p: Record<string, unknown>) => ((inserted = p), table === "leads" && state.inserts.push(p), b),
        update: (p: Record<string, unknown>) => (table === "leads" && state.updates.push(p), b),
        single: one,
        maybeSingle: one,
        then: (res: (v: unknown) => unknown) => Promise.resolve({ data: row, error: null }).then(res),
      };
      for (const m of ["select", "eq", "is", "order", "limit", "upsert", "neq", "in"]) b[m] = () => b;
      return b;
    },
  }),
}));

import { POST as hostedPOST } from "@/app/(main)/api/v1/leads/route";
import { POST as publicPOST } from "@/app/api/public/submit/[tenantSlug]/[formSlug]/route";
import { resolveCity } from "./submission-normalize";
import { getLeadCity } from "./lead-location";
import { buildLeadAnswerRows } from "@/lib/email/notify/events/new-lead-answers";

const request = (body: Record<string, unknown>) => ({ json: async () => body, headers: new Headers() }) as unknown as NextRequest;
const base = { first_name: "A", email: "sita@example.com", is_final: true };
const routes = {
  hosted: (extra: Record<string, unknown>) => hostedPOST(request({ tenant_id: TENANT, ...base, ...extra })),
  public: (extra: Record<string, unknown>) => publicPOST(request({ ...base, ...extra }), { params: Promise.resolve({ tenantSlug: "a", formSlug: "b" }) }),
};

beforeEach(() => Object.assign(state, { existing: null, inserts: [], updates: [] }));

describe("resolveCity", () => {
  it("prefers city, then city_name at the top level or in custom_fields", () => {
    expect(resolveCity({ city: " Butwal ", city_name: "Birgunj" })).toBe("Butwal");
    expect(resolveCity({ city: "  ", city_name: " Birgunj " })).toBe("Birgunj");
    expect(resolveCity({ custom_fields: { city_name: "Janakpur" } })).toBe("Janakpur");
  });
  it("ignores blank and non-string values", () => {
    expect(resolveCity({ city: 1, city_name: " ", custom_fields: { city_name: ["x"] } })).toBeNull();
    expect(resolveCity({ custom_fields: null })).toBeNull();
  });
});

describe.each(Object.entries(routes))("%s route", (_name, post) => {
  const answers = { custom_fields: { city_name: "Birgunj", country_field: "Nepal" } };
  it("saves city_name as City, keeps the answer, and never maps country_field", async () => {
    expect((await post(answers)).status).toBeLessThan(300);
    expect(state.inserts[0]).toMatchObject({ city: "Birgunj", country: null, custom_fields: answers.custom_fields });
  });
  it("fills an empty City on a repeat submission", async () => {
    state.existing = { id: "lead-1", city: null, custom_fields: {} };
    await post(answers);
    expect(state.updates[0]).toMatchObject({ city: "Birgunj" });
    expect(state.updates[0]).not.toHaveProperty("country");
  });
  it("leaves an existing City alone", async () => {
    state.existing = { id: "lead-1", city: "Pokhara", custom_fields: {} } satisfies Partial<Lead>;
    await post(answers);
    expect(state.updates.length).toBeGreaterThan(0);
    for (const u of state.updates) expect(u).not.toHaveProperty("city");
  });
});

it("getLeadCity: column, then city, then city_name", () => {
  const custom_fields = { city: "B", city_name: "C" };
  expect(getLeadCity({ city: "A", nationality: null, custom_fields })).toBe("A");
  expect(getLeadCity({ city: null, nationality: null, custom_fields })).toBe("B");
  expect(getLeadCity({ city: null, nationality: null, custom_fields: { city_name: "C" } })).toBe("C");
});

describe("answers list the same city once", () => {
  const cities = (form: FormConfig | null, lead: Record<string, unknown>) => buildLeadAnswerRows(form, lead).map((r) => r.value);
  const form = { steps: [{ title: "s", fields: [{ name: "city", label: "City", type: "text", required: false }] }] } as unknown as FormConfig;
  it("with and without a form, whichever key comes first", () => {
    expect(cities(null, { city: "Birgunj", custom_fields: { city_name: "birgunj" } })).toEqual(["Birgunj"]);
    expect(cities(form, { city: "Birgunj", custom_fields: { city_name: "Birgunj" } })).toEqual(["Birgunj"]);
    expect(cities(null, { custom_fields: { city_name: "Birgunj", city: "Birgunj" } })).toEqual(["Birgunj"]);
  });
  it("keeps both when they differ, and city_name alone", () => {
    expect(cities(null, { city: "Pokhara", custom_fields: { city_name: "Birgunj" } })).toEqual(["Pokhara", "Birgunj"]);
    expect(cities(null, { custom_fields: { city_name: "Birgunj" } })).toEqual(["Birgunj"]);
  });
});
