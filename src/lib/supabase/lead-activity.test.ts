// EDGEX-324: the lead's whole history is loaded, so the oldest (creation) row is there past 50 and past 1,000 rows.
import { describe, expect, it, vi } from "vitest";

const rows = Array.from({ length: 2500 }, (_, i) => ({ id: `a${i}` }));
const orders: string[] = [];

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
  createServiceClient: async () => {
    const q = {
      from: () => q,
      select: () => q,
      eq: () => q,
      order: (c: string) => (orders.push(c), q),
      range: async (a: number, b: number) => ({ data: rows.slice(a, b + 1), error: null }),
    };
    return q;
  },
}));

import { getLeadActivity } from "./queries";

describe("getLeadActivity", () => {
  it("returns every row, ordered by time then id", async () => {
    const out = await getLeadActivity("lead", "tenant");
    expect(out).toHaveLength(2500);
    expect(out.at(-1)).toEqual({ id: "a2499" });
    expect(orders.slice(0, 2)).toEqual(["created_at", "id"]);
  });
});
