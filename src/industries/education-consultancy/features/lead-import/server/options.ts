// What step 3 offers. The same rules are checked again on the server at Start (choices.ts).
import { getBranches, getLeadListsByTenant, getTeamMembers } from "@/lib/supabase/queries";
import { createServiceClient } from "@/lib/supabase/server";
import type { SourceOption } from "@/lib/leads/source-options";
import { canImportInto, type StageList } from "../lib/stages";
import { loadSources } from "./sources";

export interface ImportOptions {
  stages: { id: string; name: string; slug: string; intake: boolean }[];
  branches: { id: string; name: string; isDefault: boolean }[];
  members: { id: string; name: string }[];
  sources: SourceOption[];
}

export async function loadImportOptions(tenantId: string): Promise<ImportOptions> {
  const [lists, branches, members, sources] = await Promise.all([
    getLeadListsByTenant(tenantId),
    getBranches(tenantId),
    getTeamMembers(tenantId),
    createServiceClient().then((supabase) => loadSources(supabase, tenantId)),
  ]);
  return {
    stages: lists.filter((l) => canImportInto(l as unknown as StageList)).map((l) => ({ id: l.id, name: l.name, slug: l.slug, intake: !!(l as unknown as StageList).is_intake })),
    branches: branches.map((b) => ({ id: b.id, name: b.name, isDefault: !!(b as { is_default?: boolean }).is_default })),
    members: members.map((m) => ({ id: m.user_id, name: m.name })),
    sources,
  };
}
