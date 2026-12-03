import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/api/response", () => ({ apiError: vi.fn() }));

import { counselorFirstNameFor } from "./claim";

const dbWith = (user: unknown, fail = false) => ({ auth: { admin: { getUserById: async () => { if (fail) throw new Error("down"); return { data: { user } }; } } } }) as never;

describe("counselorFirstNameFor", () => {
  it("first word of the profile name (name, else full_name)", async () => {
    expect(await counselorFirstNameFor(dbWith({ user_metadata: { name: "Sneha Rai" }, email: "x@y.com" }), "u1")).toBe("Sneha");
    expect(await counselorFirstNameFor(dbWith({ user_metadata: { full_name: "Anish Balami" } }), "u1")).toBe("Anish");
  });
  it("never falls back to the email (no leaking of an address)", async () => {
    expect(await counselorFirstNameFor(dbWith({ user_metadata: {}, email: "sadin@zunkireelabs.com" }), "u1")).toBeNull();
  });
  it("plain text and at most 40 characters", async () => {
    expect(await counselorFirstNameFor(dbWith({ user_metadata: { name: "<b>Mira</b> Thapa" } }), "u1")).toBe("Mira");
    const long = await counselorFirstNameFor(dbWith({ user_metadata: { name: "A".repeat(100) } }), "u1");
    expect(long).toHaveLength(40);
  });
  it("a failed lookup is null, never a throw", async () => {
    expect(await counselorFirstNameFor(dbWith(null, true), "u1")).toBeNull();
  });
});
