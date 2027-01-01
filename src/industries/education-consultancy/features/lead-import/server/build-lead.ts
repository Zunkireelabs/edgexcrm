// One checked row -> the lead Add lead would have made. Every key is always present: a bulk insert needs equal shapes.
import { normalizeLegacySource } from "@/lib/leads/source-mapping";
import type { ImportValues } from "../lib/fields";
import type { ImportChoices } from "./choices";

export function buildLead(run: { id: string; kind: "lead" | "contact"; choices: ImportChoices }, rowId: string, values: ImportValues, destinations: string[]) {
  const { kind, choices } = run;
  const source = normalizeLegacySource({ intakeSource: choices.source, intakeMedium: "import" });
  return {
    id: rowId,
    pipeline_id: choices.pipeline_id,
    stage_id: choices.stage_id,
    status: choices.status,
    list_id: kind === "lead" ? choices.list_id : null,
    branch_id: choices.branch_id,
    assigned_to: choices.assigned_to,
    step: 1,
    is_final: true,
    session_id: null,
    first_name: values.first_name ?? null,
    last_name: values.last_name ?? null,
    email: values.email ?? null,
    phone: values.phone ?? null,
    city: values.city ?? null,
    country: values.country ?? null,
    destinations,
    // The mark other imports use: Pulse counts these as imported, not as new enquiries.
    custom_fields: { import_batch: run.id },
    file_urls: {},
    tags: kind === "contact" ? ["other"] : ["student"],
    intake_source: source.intake_source,
    intake_medium: source.intake_medium,
    intake_account: source.intake_account,
    intake_campaign: source.intake_campaign,
  };
}
