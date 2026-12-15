// EDGEX-279: auto-link by phone must agree on the country code, not only the last 10 digits. Mocked DB.
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import { resolveLeadByPhone } from "./process-inbound";

const dbWith = (rows: { id: string; phone: string }[]) => {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "filter"]) b[m] = () => b;
  b.then = (r: (v: unknown) => void) => r({ data: rows });
  return { from: () => b } as never;
};
const link = (sender: string | null, rows: { id: string; phone: string }[]) => resolveLeadByPhone(dbWith(rows), "t1", sender);

describe("resolveLeadByPhone — country code must match", () => {
  it("+91 sender never links to a +977 lead with the same last 10 digits", async () => {
    expect(await link("+917624807563", [{ id: "L1", phone: "+977-07624807563" }])).toBeNull();
  });
  it("+977 sender links to a bare local lead (default dial code +977)", async () => {
    expect(await link("+9779812345678", [{ id: "L1", phone: "9812345678" }])).toBe("L1");
  });
  it("exact international match links", async () => {
    expect(await link("+917624807563", [{ id: "L1", phone: "+91-7624807563" }])).toBe("L1");
  });
  it("trunk zero with the same dial code still links", async () => {
    expect(await link("+9777624807563", [{ id: "L1", phone: "+977-07624807563" }])).toBe("L1");
  });
  it("two same-country candidates → no link", async () => {
    expect(await link("+9779812345678", [{ id: "L1", phone: "+977-9812345678" }, { id: "L2", phone: "9812345678" }])).toBeNull();
  });
  it("one same-country plus one other-country candidate → the same-country one", async () => {
    expect(await link("+9779812345678", [{ id: "L1", phone: "+91-9812345678" }, { id: "L2", phone: "+977-9812345678" }])).toBe("L2");
  });
  it("a too-short number → null without querying", async () => {
    expect(await link("+12345", [{ id: "L1", phone: "12345" }])).toBeNull();
    expect(await link(null, [])).toBeNull();
  });
});
