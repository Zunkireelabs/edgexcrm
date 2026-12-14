// EDGEX-228: the Program suggestions Add application and Edit application both show — one rule, not two
// copies. Nothing until a University is typed; then the chosen university's catalog programs first
// ("Programs at …"), then any other names the screen passes in.

import type { SuggestGroup } from "@/components/ui/suggest-input";
import type { PartnerCollegeOption, ProgramOption } from "../hooks/use-application-reference-data";

/** The catalog id of the typed University (exact name, case-insensitive), or null for a free-typed one. */
export function findCollegeId(universityName: string, colleges: PartnerCollegeOption[]): string | null {
  const t = universityName.trim().toLowerCase();
  if (!t) return null;
  return colleges.find((c) => c.name.toLowerCase() === t)?.id ?? null;
}

export function programSuggestionGroups(input: {
  universityName: string;
  universityId: string | null;
  programsByUniversity: Record<string, ProgramOption[]>;
  /** Shown after the university's own programs (Add: past applications' programs; Edit: every catalog program). */
  otherPrograms?: string[];
}): SuggestGroup[] {
  const uni = input.universityName.trim();
  if (!uni) return [];
  const atUni = input.universityId ? (input.programsByUniversity[input.universityId] ?? []).map((p) => p.name) : [];
  const taken = new Set(atUni.map((n) => n.toLowerCase()));
  const others = (input.otherPrograms ?? []).filter((n) => !taken.has(n.toLowerCase()));
  const groups: SuggestGroup[] = [];
  if (atUni.length > 0) groups.push({ label: `Programs at ${uni}`, items: atUni });
  if (others.length > 0) groups.push({ label: atUni.length > 0 ? "Other programs" : "Programs", items: others });
  return groups;
}
