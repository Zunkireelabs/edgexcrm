/** EDGEX-307: who works the front desk. The one rule behind the check-in page, its APIs and the assign-after-a-visit rule. */
export function isFrontDesk(baseTier: string | null | undefined, positionSlug: string | null | undefined): boolean {
  return baseTier === "owner" || baseTier === "admin" || positionSlug === "lead-executive" || positionSlug === "branch-manager";
}
