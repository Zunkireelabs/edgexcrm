import { NextRequest } from "next/server";
import { authenticateRequest, requireAdmin } from "@/lib/api/auth";
import {
  apiSuccess,
  apiUnauthorized,
  apiForbidden,
  apiError,
  apiValidationError,
} from "@/lib/api/response";
import { validate, required, maxLength } from "@/lib/api/validation";
import { createRequestLogger } from "@/lib/logger";
import { scopedClient } from "@/lib/supabase/scoped";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import {
  validateSequenceSteps,
  type SequenceStepInput,
} from "@/industries/_shared/features/outreach/lib/validate-steps";
import { ON_REPLY_VALUES, type OnReply } from "@/industries/_shared/features/outreach/lib/stop-on-reply";
import { validateSendWindow } from "@/industries/_shared/features/outreach/lib/send-window";
import { DEFAULT_OUTREACH_CHANNEL, isOutreachChannel } from "@/industries/_shared/features/outreach/lib/channel";

export async function GET(request: NextRequest) {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.OUTREACH)) return apiForbidden();

  // ?channel=email|sms narrows the list to one channel; omitted returns every channel.
  const channelParam = request.nextUrl.searchParams.get("channel");
  if (channelParam !== null && !isOutreachChannel(channelParam)) {
    return apiValidationError({ channel: ["Must be one of: email, sms"] });
  }

  const db = await scopedClient(auth);
  let query = db
    .from("email_sequences")
    // sequence_stage_triggers: the stages this sequence auto-enrolls from (migration 277), for the "Auto-enroll" pill on each row
    .select("*, email_sequence_steps(*), sequence_stage_triggers(list_id, is_active, lead_lists(name, sort_order))")
    .eq("status", "active");
  if (channelParam) query = query.eq("channel", channelParam);
  const { data, error } = await query
    .order("step_order", { referencedTable: "email_sequence_steps", ascending: true })
    .order("created_at", { ascending: false });

  if (error) return apiError("DB_ERROR", "Failed to fetch message plans", 500);
  return apiSuccess(data ?? []);
}

export async function POST(request: NextRequest) {
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({ requestId, method: "POST", path: "/api/v1/outreach/sequences" });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.OUTREACH)) return apiForbidden();
  if (!requireAdmin(auth)) return apiForbidden();

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return apiError("INVALID_JSON", "Request body must be valid JSON", 400);
  }

  const { valid, errors } = validate(body, {
    name: [required("name"), maxLength(200)],
  });
  if (!valid) return apiValidationError(errors);

  if (body.channel !== undefined && !isOutreachChannel(body.channel)) {
    return apiValidationError({ channel: ["Must be one of: email, sms"] });
  }
  const channel = isOutreachChannel(body.channel) ? body.channel : DEFAULT_OUTREACH_CHANNEL;

  const stepsError = validateSequenceSteps(body.steps, channel);
  if (stepsError) return apiValidationError({ steps: [stepsError] });

  if (body.on_reply !== undefined && !ON_REPLY_VALUES.includes(body.on_reply as OnReply)) {
    return apiValidationError({ on_reply: ["Must be one of: pause, end, continue"] });
  }

  const sendWindow = validateSendWindow(body.send_window);
  if (!sendWindow.ok) return apiValidationError({ send_window: [sendWindow.error] });

  const db = await scopedClient(auth);

  const { data: sequence, error: seqError } = await db
    .from("email_sequences")
    .insert({
      name: String(body.name).trim(),
      description: body.description ? String(body.description) : null,
      // Which channel this sequence sends on (migration 274). Fixed at creation; email and SMS never mix.
      channel,
      // OUTREACH-PHASE2-BRIEF.md §4 — sequence-level, not per-step or
      // per-tenant. Defaults false so a tenant that never sets it (every
      // it_agency sequence today) keeps the exact manual-copy behavior.
      auto_send: body.auto_send === true,
      // What a lead's reply does to their enrollment (migration 257). Omitted -> the column default, 'pause'.
      ...(body.on_reply !== undefined ? { on_reply: body.on_reply as OnReply } : {}),
      // When steps may go out (migration 260). Omitted / null = no window = send as soon as due.
      send_window: sendWindow.window,
      created_by: auth.userId,
    })
    .select("*")
    .single();

  if (seqError || !sequence) {
    log.error({ error: seqError }, "Failed to create the message plan");
    return apiError("DB_ERROR", "Failed to create the message plan", 500);
  }

  const sequenceRow = sequence as { id: string };
  const steps = (body.steps as SequenceStepInput[]).map((s) => ({
    sequence_id: sequenceRow.id,
    step_order: s.step_order,
    delay_days: s.delay_days ?? 0,
    send_time: s.send_time || null,
    subject_template: s.subject_template ?? "",
    body_template: s.body_template ?? "",
    draft_source: s.draft_source ?? "template",
    ai_instructions: s.ai_instructions ?? null,
  }));

  const { data: createdSteps, error: stepsInsertError } = await db
    .from("email_sequence_steps")
    .insert(steps)
    .select("*");

  if (stepsInsertError) {
    log.error({ error: stepsInsertError }, "Failed to save the messages");
    return apiError("DB_ERROR", "Failed to save the messages", 500);
  }

  log.info({ sequenceId: sequenceRow.id }, "Sequence created");
  return apiSuccess({ ...sequence, email_sequence_steps: createdSteps ?? [] }, 201);
}
