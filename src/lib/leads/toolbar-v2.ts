// The ONE rule for "this Leads page uses the v2 toolbar + grid" (EDGEX-116/117): education_consultancy with the
// advanced-filters flag on. leads-table.tsx and leads/page.tsx both call this, so the page and the table can never
// disagree about it (EDGEX-216: the Board | List toggle only exists on this path).
export function isLeadsToolbarV2(industryId: string | null | undefined): boolean {
  return process.env.NEXT_PUBLIC_ADVANCED_FILTERS === "1" && industryId === "education_consultancy";
}
