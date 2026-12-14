// WhatsApp template manager (EDGEX-273), admin only. Status is read live from Meta: no table, no webhook.
// GET    /api/v1/inbox/channels/[id]/templates          → { templates: [{ id, name, language, category, status, rejectedReason, bodyText }] }
// POST   /api/v1/inbox/channels/[id]/templates          → create + submit for approval; body = NewTemplateInput → { id, status, category }
// DELETE /api/v1/inbox/channels/[id]/templates?name=x   → delete every language of that template
// Not WhatsApp → 422 NOT_WHATSAPP; no WABA id → 422 NO_WABA_ID; token unreadable → 500; Meta → 502 plain reason, never the token.

import { NextRequest } from "next/server";
import { authenticateRequest, requireAdmin } from "@/lib/api/auth";
import { apiUnauthorized, apiForbidden, apiNotFound, apiSuccess, apiError } from "@/lib/api/response";
import { scopedClient } from "@/lib/supabase/scoped";
import { GRAPH_API_BASE } from "@/lib/inbox/graph-api";
import { graphPost, graphDelete } from "@/lib/inbox/whatsapp-health";
import { wabaAccess, notWhatsApp } from "@/lib/inbox/whatsapp-templates-server";
import { listTemplates, validateNewTemplate, buildCreatePayload, type NewTemplateInput } from "@/lib/inbox/whatsapp-templates";

type Params = { params: Promise<{ id: string }> };

/** Admin + this tenant's WhatsApp channel + its WABA id and token, or the error response. */
async function channelAccess({ params }: Params) {
  const auth = await authenticateRequest();
  if (!auth) return { ok: false as const, response: apiUnauthorized() };
  if (!requireAdmin(auth)) return { ok: false as const, response: apiForbidden() };
  const { id } = await params;
  const db = await scopedClient(auth);
  const { data } = await db.from("inbox_channels").select("id, provider, access_token, meta").eq("id", id).maybeSingle();
  const channel = data as { id: string; provider: string; access_token: string | null; meta: Record<string, unknown> | null } | null;
  if (!channel) return { ok: false as const, response: apiNotFound("Channel") };
  if (channel.provider !== "whatsapp") return notWhatsApp();
  return wabaAccess(channel);
}

const metaFailed = (message: string) => apiError("WHATSAPP_ERROR", message, 502);
const templatesUrl = (wabaId: string) => `${GRAPH_API_BASE}/${encodeURIComponent(wabaId)}/message_templates`;

export async function GET(_request: Request, ctx: Params) {
  const access = await channelAccess(ctx);
  if (!access.ok) return access.response;
  const listed = await listTemplates({ wabaId: access.wabaId, token: access.token });
  if (!listed.ok) return metaFailed(listed.message);
  return apiSuccess({
    templates: listed.templates.map((t) => ({
      id: t.id ?? null,
      name: t.name ?? "",
      language: t.language ?? "",
      category: t.category ?? "",
      status: t.status ?? "",
      rejectedReason: t.rejected_reason && t.rejected_reason !== "NONE" ? t.rejected_reason : null,
      bodyText: t.components?.find((c) => (c.type ?? "").toUpperCase() === "BODY")?.text ?? "",
    })),
  });
}

export async function POST(request: NextRequest, ctx: Params) {
  const access = await channelAccess(ctx);
  if (!access.ok) return access.response;
  const input = (await request.json().catch(() => null)) as NewTemplateInput | null;
  // Meta's rules first: nothing goes to Meta unless the template would pass them.
  const invalid = input ? validateNewTemplate(input) : "Fill in the template.";
  if (invalid || !input) return apiError("TEMPLATE_INVALID", invalid ?? "Fill in the template.", 422);
  const res = await graphPost(templatesUrl(access.wabaId), access.token, buildCreatePayload(input));
  if (!res.ok) return metaFailed(res.message);
  const d = (res.data ?? {}) as { id?: unknown; status?: unknown; category?: unknown };
  // Meta may move a template to another category: report what Meta says.
  return apiSuccess({ id: d.id ?? null, status: d.status ?? null, category: d.category ?? input.category });
}

export async function DELETE(request: NextRequest, ctx: Params) {
  const access = await channelAccess(ctx);
  if (!access.ok) return access.response;
  const name = new URL(request.url).searchParams.get("name") ?? "";
  if (!/^[a-z0-9_]{1,512}$/.test(name)) return apiError("TEMPLATE_INVALID", "Which template? Give its name.", 422);
  const res = await graphDelete(`${templatesUrl(access.wabaId)}?name=${encodeURIComponent(name)}`, access.token);
  if (!res.ok) return metaFailed(res.message);
  return apiSuccess({ deleted: name });
}
