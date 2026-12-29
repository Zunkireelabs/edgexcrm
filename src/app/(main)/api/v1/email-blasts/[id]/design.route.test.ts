// EDGEX-312: saving a design through PATCH, and who may.
import { describe, it, expect, vi } from "vitest";
import type { NextRequest } from "next/server";

const guardMock = vi.fn();
vi.mock("@/lib/email/outbound/api-guard", () => ({ requireEmailCampaignsAccess: guardMock }));

const WORDS = { design: "clean", eyebrow: "", heading: "H", body_html: "<p>b</p>", cta_label: "", cta_url: "", signoff: "" };

function setup(industryId: string) {
  const saved: Record<string, unknown>[] = [];
  const db = {
    from: () => ({
      select: () => ({ eq: () => ({ is: () => ({ maybeSingle: () => Promise.resolve({ data: { id: "b", status: "draft" }, error: null }) }) }) }),
      update: (patch: Record<string, unknown>) => {
        saved.push(patch);
        const chain = { eq: () => chain, select: () => chain, maybeSingle: () => Promise.resolve({ data: { id: "b", ...patch }, error: null }) };
        return chain;
      },
    }),
  };
  guardMock.mockResolvedValue({ ok: true, auth: { userId: "u", tenantId: "t", role: "owner", industryId }, db });
  return saved;
}
const patch = async (body: unknown) =>
  (await import("./route")).PATCH({ json: () => Promise.resolve(body) } as unknown as NextRequest, { params: Promise.resolve({ id: "b" }) });

describe("PATCH design", () => {
  it("saves the words only, and never a schedule time", async () => {
    const saved = setup("education_consultancy");
    expect((await patch({ design: { ...WORDS, brand: "x" }, scheduled_for: "2030-01-01T00:00:00Z" })).status).toBe(200);
    expect(saved).toEqual([{ design: WORDS }]);
  });
  it("is 403 for construction, which can still clear it and edit the rest", async () => {
    const saved = setup("construction");
    expect((await patch({ design: WORDS })).status).toBe(403);
    expect((await patch({ design: null, name: "n" })).status).toBe(200);
    expect(saved).toEqual([{ name: "n", design: null }]);
  });
});
