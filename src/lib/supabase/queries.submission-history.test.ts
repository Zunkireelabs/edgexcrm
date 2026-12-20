import { describe, it, expect, vi } from "vitest";

const tables: Record<string, unknown[]> = {
  lead_submissions: [
    { id: "s1", form_config_id: "f1", custom_fields: {}, raw_payload: { degree_level: "Masters", secret_note: "no" } },
    { id: "s2", form_config_id: null, custom_fields: {}, raw_payload: { secret_note: "no" } },
  ],
  form_configs: [{ id: "f1", name: "F", steps: [{ fields: [{ name: "degree_level" }] }] }],
};
vi.mock("./server", () => ({
  createClient: vi.fn(),
  createServiceClient: vi.fn(async () => ({
    from: (t: string) => {
      const q = { select: () => q, eq: () => q, in: () => q, order: () => q, then: (ok: (v: unknown) => void) => ok({ data: tables[t], error: null }) };
      return q;
    },
  })),
}));

import { getLeadSubmissionHistory } from "./queries";

describe("getLeadSubmissionHistory", () => {
  it("returns only the raw_payload keys the form asks", async () => {
    const [withForm, noForm] = await getLeadSubmissionHistory("l1", "t1");
    expect(withForm.raw_payload).toEqual({ degree_level: "Masters" });
    expect(noForm.raw_payload).toBeNull();
  });
});
