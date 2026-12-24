import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";

// EDGEX-308: who may switch "everyone with the Inbox sees every WhatsApp chat", and when.

const { authMock, auditMock } = vi.hoisted(() => ({ authMock: vi.fn(), auditMock: vi.fn() }));
let fake: ReturnType<typeof fakeSupabase>;

vi.mock("@/lib/api/auth", () => ({ authenticateRequest: () => authMock(), requireAdmin: () => true }));
vi.mock("@/lib/api/audit", () => ({ createAuditLog: auditMock }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => fake.db }));

import { PATCH } from "./route";

const OWNER = { userId: "u1", tenantId: "t1", role: "owner", industryId: "education_consultancy" };
const patch = (body: unknown) => PATCH({ json: async () => body } as never);
const seed = (masking: boolean, all: boolean) => {
  fake = fakeSupabase({ tenants: [{ id: "t1", inbox_mask_contacts: masking, inbox_all_whatsapp: all, timezone: "Asia/Kathmandu" }] });
};
const stored = () => fake.tables.tenants[0].inbox_all_whatsapp;

beforeEach(() => {
  authMock.mockReset().mockResolvedValue(OWNER);
  auditMock.mockReset();
  seed(true, false);
});

describe("PATCH /inbox/masking all_whatsapp", () => {
  it("the owner turns it on, and it is logged", async () => {
    expect((await patch({ all_whatsapp: true })).status).toBe(200);
    expect(stored()).toBe(true);
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: "tenant.inbox_all_whatsapp_changed", changes: { inbox_all_whatsapp: { old: false, new: true } } }),
    );
  });

  it.each([
    ["an admin", { ...OWNER, role: "admin" }],
    ["an IT agency", { ...OWNER, industryId: "it_agency" }],
  ])("%s is refused", async (_name, auth) => {
    authMock.mockResolvedValue(auth);
    expect((await patch({ all_whatsapp: true })).status).toBe(403);
    expect(stored()).toBe(false);
  });

  it("refused while masking is off", async () => {
    seed(false, false);
    const res = await patch({ all_whatsapp: true });
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toBe("Hide contact details first.");
    expect(stored()).toBe(false);
  });

  it("turning it off always works", async () => {
    seed(false, true);
    authMock.mockResolvedValue({ ...OWNER, industryId: "it_agency" });
    expect((await patch({ all_whatsapp: false })).status).toBe(200);
    expect(stored()).toBe(false);
  });

  it.each([{}, null, { enabled: true, all_whatsapp: true }, { all_whatsapp: "yes" }, { enabled: 1 }])("422 for %o", async (body) => {
    expect((await patch(body)).status).toBe(422);
    expect(fake.tables.tenants[0]).toMatchObject({ inbox_mask_contacts: true, inbox_all_whatsapp: false });
  });
});
