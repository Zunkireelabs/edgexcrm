// The Source choices of this tenant: the same list the lead profile uses.
import type { SupabaseClient } from "@supabase/supabase-js";
import { mergeSourceOptions, type SourceOption } from "@/lib/leads/source-options";

export async function loadSources(supabase: Pick<SupabaseClient, "from">, tenantId: string): Promise<SourceOption[]> {
  const { data, error } = await supabase
    .from("lead_source_options")
    .select("value, label")
    .eq("tenant_id", tenantId)
    .eq("kind", "category")
    .order("created_at", { ascending: true });
  if (error) throw error;
  return mergeSourceOptions("category", (data ?? []) as SourceOption[]);
}
