// Who sees which contacts ("other" people): owners and admins every branch, everyone else only their own branch.
// One rule for the Contacts page's first load and for GET /api/v1/leads?contacts=1.

/** branchId to filter on (null = all branches); null result = this person sees no contacts. */
export function contactsScope(baseTier: string, branchId: string | null): { branchId: string | null } | null {
  if (baseTier === "owner" || baseTier === "admin") return { branchId: null };
  return branchId ? { branchId } : null;
}
