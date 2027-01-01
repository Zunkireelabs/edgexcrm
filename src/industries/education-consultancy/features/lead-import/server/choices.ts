// Step 3, checked on the server once at Start, with the rules Add lead uses. The runner only applies the result.
import type { AuthContext } from "@/lib/api/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { resolveLeadPipelineAndStage } from "@/lib/leads/pipeline-resolution";
import { getPipelineLandingStage } from "@/lib/leads/pipeline-stage";
import { creationBranchForAssignee, resolveLeadBranch } from "@/lib/leads/branch-resolution";
import { isAssigneePermittedForStage } from "@/industries/education-consultancy/lead-assignment-by-stage";
import { IMPORT_SOURCES } from "../lib/fields";

export interface ImportChoices {
  list_id: string | null;
  pipeline_id: string;
  stage_id: string;
  status: string;
  branch_id: string | null;
  assigned_to: string | null;
  source: string;
}

export interface StageList {
  id: string;
  slug: string;
  pipeline_id: string | null;
  is_archive: boolean | null;
  is_staging: boolean | null;
  is_intake: boolean | null;
}

/**
 * Stages an imported lead may go to. Not the archive or the staging lists — except the intake list ("New Leads"), where
 * every new lead goes. Not Prospects: that needs the student's qualification, which a file does not carry.
 */
export function canImportInto(list: StageList): boolean {
  return !list.is_archive && (!list.is_staging || !!list.is_intake) && list.slug !== "prospects";
}

interface Member {
  role: string;
  positions: { slug?: string } | { slug?: string }[] | null;
}
type Result = { ok: true; choices: ImportChoices } | { ok: false; errors: Record<string, string[]> };
const fail = (field: string, message: string): Result => ({ ok: false, errors: { [field]: [message] } });

export async function resolveChoices(auth: AuthContext, kind: "lead" | "contact", input: Record<string, unknown>): Promise<Result> {
  const supabase = await createServiceClient();
  const text = (key: string) => (typeof input[key] === "string" && input[key] ? (input[key] as string) : null);

  const source = text("source") ?? "Import";
  if (!(IMPORT_SOURCES as readonly string[]).includes(source)) return fail("source", "Unknown source");

  const resolved = await resolveLeadPipelineAndStage(supabase, { tenantId: auth.tenantId, statusSlug: "new", strictStatus: false });
  if (!resolved.ok) return fail("list_id", "This account has no default pipeline");
  let { pipelineId, stageId, statusSlug } = resolved;

  let list: StageList | null = null;
  if (kind === "lead") {
    const listId = text("list_id");
    if (!listId) return fail("list_id", "Choose a stage");
    const { data, error } = await supabase
      .from("lead_lists")
      .select("id, slug, pipeline_id, is_archive, is_staging, is_intake")
      .eq("tenant_id", auth.tenantId)
      .eq("id", listId)
      .maybeSingle();
    if (error) throw error;
    list = data as StageList | null;
    if (!list) return fail("list_id", "Stage not found");
    if (!canImportInto(list)) return fail("list_id", "Leads cannot be imported into this stage");
    if (list.pipeline_id) {
      const landing = await getPipelineLandingStage(supabase, list.pipeline_id);
      if (landing) [pipelineId, stageId, statusSlug] = [list.pipeline_id, landing.id, landing.slug];
    }
  }

  const branch = text("branch_id");
  if (branch) {
    const { data, error } = await supabase.from("branches").select("id").eq("tenant_id", auth.tenantId).eq("id", branch).maybeSingle();
    if (error) throw error;
    if (!data) return fail("branch_id", "Branch not found");
  }

  const assignee = text("assigned_to");
  let member: Member | null = null;
  if (assignee) {
    const { data, error } = await supabase
      .from("tenant_users")
      .select("role, positions(slug)")
      .eq("tenant_id", auth.tenantId)
      .eq("user_id", assignee)
      .maybeSingle();
    if (error) throw error;
    member = data as Member | null;
    if (!member) return fail("assigned_to", "Assignee is not a member of this tenant");
  }

  const branchId = await creationBranchForAssignee(supabase, {
    tenantId: auth.tenantId,
    creationBranchId: await resolveLeadBranch(supabase, { tenantId: auth.tenantId, explicitBranchId: branch, callerBranchId: auth.branchId }),
    explicitBranchId: branch,
    assigneeId: assignee,
  });

  if (assignee && member && list) {
    const position = Array.isArray(member.positions) ? member.positions[0] : member.positions;
    const rule = { stageSlug: list.slug, assigneeId: assignee, assigneeRole: member.role, assigneeSlug: position?.slug ?? null };
    let permitted = isAssigneePermittedForStage(rule);
    if (!permitted && branchId) {
      const { data } = await supabase.from("branches").select("manager_user_id").eq("id", branchId).maybeSingle();
      permitted = isAssigneePermittedForStage({ ...rule, branchManagerId: (data as { manager_user_id: string | null } | null)?.manager_user_id });
    }
    if (rule.assigneeSlug && !permitted) return fail("assigned_to", "This person cannot be given leads in that stage");
  }

  return {
    ok: true,
    choices: {
      list_id: list?.id ?? null,
      pipeline_id: pipelineId,
      stage_id: stageId,
      status: statusSlug,
      branch_id: branchId,
      assigned_to: assignee,
      source,
    },
  };
}
