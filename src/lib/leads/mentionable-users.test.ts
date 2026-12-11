import { describe, it, expect } from "vitest";
import type { ScopedClient } from "@/lib/supabase/scoped";
import { getMentionableUserIds } from "./mentionable-users";

// No DB: a fake ScopedClient over in-memory tables (tenant filter is the wrapper's job, so not modelled).
type Row = Record<string, unknown>;

function fakeDb(tables: Record<string, Row[]>, failTable?: string) {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      const chain = {
        select: () => chain,
        eq: (col: string, val: unknown) => (filters.push((r) => r[col] === val), chain),
        in: (col: string, vals: unknown[]) => (filters.push((r) => vals.includes(r[col])), chain),
        then: (resolve: (v: unknown) => unknown) =>
          Promise.resolve(
            table === failTable
              ? { data: null, error: { message: "boom" } }
              : { data: (tables[table] ?? []).filter((r) => filters.every((f) => f(r))), error: null },
          ).then(resolve),
      };
      return chain;
    },
  } as unknown as ScopedClient;
}

const TENANT_USERS = [
  { user_id: "ktm-1", branch_id: "ktm" },
  { user_id: "ktm-2", branch_id: "ktm" },
  { user_id: "brt-assignee", branch_id: "brt" },
  { user_id: "brt-collab", branch_id: "brt" },
  { user_id: "brt-other", branch_id: "brt" },
];

describe("getMentionableUserIds", () => {
  it("branch members ∪ current assignees ∪ collaborators, deduped — other-branch people only when on the lead", async () => {
    const db = fakeDb({
      tenant_users: TENANT_USERS,
      lead_branches: [
        { lead_id: "lead-1", assigned_to: "brt-assignee" },
        { lead_id: "lead-1", assigned_to: "ktm-1" },
        { lead_id: "lead-2", assigned_to: "brt-other" },
      ],
      lead_collaborators: [
        { lead_id: "lead-1", user_id: "brt-collab" },
        { lead_id: "lead-1", user_id: "ktm-2" },
      ],
    });
    const ids = await getMentionableUserIds(db, { id: "lead-1", assigned_to: "brt-assignee", branch_id: "ktm" });
    expect(ids.sort()).toEqual(["brt-assignee", "brt-collab", "ktm-1", "ktm-2"]);
  });

  it("drops assignees/collaborators who are no longer tenant members", async () => {
    const db = fakeDb({
      tenant_users: TENANT_USERS,
      lead_branches: [],
      lead_collaborators: [{ lead_id: "lead-1", user_id: "left-the-company" }],
    });
    const ids = await getMentionableUserIds(db, { id: "lead-1", assigned_to: "also-gone", branch_id: "ktm" });
    expect(ids.sort()).toEqual(["ktm-1", "ktm-2"]);
  });

  it("a lead with no branch offers every tenant member", async () => {
    const db = fakeDb({ tenant_users: TENANT_USERS, lead_branches: [], lead_collaborators: [] });
    const ids = await getMentionableUserIds(db, { id: "lead-1", assigned_to: null, branch_id: null });
    expect(ids.sort()).toEqual(TENANT_USERS.map((u) => u.user_id).sort());
  });

  it.each(["tenant_users", "lead_branches", "lead_collaborators"])("throws when the %s lookup fails (never a silently short list)", async (table) => {
    const db = fakeDb({ tenant_users: TENANT_USERS, lead_branches: [], lead_collaborators: [] }, table);
    await expect(getMentionableUserIds(db, { id: "lead-1", assigned_to: "brt-assignee", branch_id: "ktm" })).rejects.toThrow(/lookup failed/);
  });
});
