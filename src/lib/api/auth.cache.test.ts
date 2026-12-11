// EDGEX-248: buildUserAuthContext remembers the built context for 30s per process; in-app writes invalidate it.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const state = vi.hoisted(() => ({ singles: 0, row: null as unknown }));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@supabase/ssr", () => ({ createServerClient: vi.fn() }));
vi.mock("@/lib/leads/branch-membership", () => ({ branchMemberIds: vi.fn(async () => []) }));
vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: async () => {
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.eq = () => q;
    q.single = async () => { state.singles++; return { data: state.row }; };
    return { from: () => q, auth: { admin: { getUserById: async () => ({ data: { user: { email: "x@y.z" } } }) } } };
  },
}));

import { buildUserAuthContext, invalidateAuthCache } from "./auth";

const member = (over: Record<string, unknown> = {}) => ({
  tenant_id: "t1", role: "member", position_id: null, branch_id: null, suspended_at: null,
  tenants: { industry_id: "education_consultancy", plan: "starter", entitlement_overrides: {} }, positions: null, ...over,
});

beforeEach(() => { vi.useFakeTimers(); state.singles = 0; state.row = member(); invalidateAuthCache(); });
afterEach(() => vi.useRealTimers());

describe("buildUserAuthContext cache", () => {
  it("2 calls within 30s = 1 DB query", async () => {
    const a = await buildUserAuthContext("u1", undefined, "a@b.c");
    const b = await buildUserAuthContext("u1", undefined, "a@b.c");
    expect(state.singles).toBe(1);
    expect(b).toEqual(a);
  });

  it("after 30s a new query is made", async () => {
    await buildUserAuthContext("u1", undefined, "a@b.c");
    vi.advanceTimersByTime(30_001);
    await buildUserAuthContext("u1", undefined, "a@b.c");
    expect(state.singles).toBe(2);
  });

  it("invalidateAuthCache(user) forces a new query; other users stay cached; no arg clears all", async () => {
    await buildUserAuthContext("u1", undefined, "a@b.c");
    await buildUserAuthContext("u2", undefined, "d@e.f");
    invalidateAuthCache("u1");
    await buildUserAuthContext("u1", undefined, "a@b.c");
    await buildUserAuthContext("u2", undefined, "d@e.f");
    expect(state.singles).toBe(3);
    invalidateAuthCache();
    await buildUserAuthContext("u2", undefined, "d@e.f");
    expect(state.singles).toBe(4);
  });

  it("a suspended or missing member is never cached", async () => {
    state.row = member({ suspended_at: "2026-01-01" });
    expect(await buildUserAuthContext("u1", undefined, "a@b.c")).toBeNull();
    state.row = null;
    expect(await buildUserAuthContext("u1", undefined, "a@b.c")).toBeNull();
    state.row = member(); // reinstated: allowed again at once, nothing stale
    expect(await buildUserAuthContext("u1", undefined, "a@b.c")).not.toBeNull();
    expect(state.singles).toBe(3);
  });

  it("a different email gets its own entry (never another caller's email)", async () => {
    const a = await buildUserAuthContext("u1", undefined, "a@b.c");
    const b = await buildUserAuthContext("u1", undefined, "other@b.c");
    expect([a?.email, b?.email]).toEqual(["a@b.c", "other@b.c"]);
    expect(state.singles).toBe(2);
  });

  it("holds at 1000 entries, dropping the oldest", async () => {
    for (let i = 0; i < 1001; i++) await buildUserAuthContext(`u${i}`, undefined, "a@b.c");
    expect(state.singles).toBe(1001);
    await buildUserAuthContext("u1000", undefined, "a@b.c"); // newest: still cached
    expect(state.singles).toBe(1001);
    await buildUserAuthContext("u0", undefined, "a@b.c"); // oldest: was evicted
    expect(state.singles).toBe(1002);
  });
});
