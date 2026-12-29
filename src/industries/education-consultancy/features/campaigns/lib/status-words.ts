/** What a person reads for a contest's saved status. */
export const CONTEST_STATUS: Record<string, { label: string; tone: "neutral" | "blue" | "green" }> = {
  active: { label: "Active", tone: "green" },
  final: { label: "Finished", tone: "blue" },
  draft: { label: "Draft", tone: "neutral" },
};
