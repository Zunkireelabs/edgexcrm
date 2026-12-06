import type { AuthContext } from "@/lib/api/auth";
import { apiError, apiForbidden, apiNotFound, apiValidationError } from "@/lib/api/response";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { logger } from "@/lib/logger";
import type { ScopedClient } from "@/lib/supabase/scoped";
import { parseAttachmentIds, resolveDocumentAttachments, type ResolvedAttachment } from "./document-attachments";
import { attachmentLogFields, checkCombinedAttachments, prepareDeviceAttachments } from "./device-attachments";

export type EmailAttachments =
  | { ok: true; edgex: ResolvedAttachment[]; computer: ResolvedAttachment[] }
  | { ok: false; response: Response };

/**
 * Everything an email will carry, resolved and checked BEFORE any send and before any provisional thread or reply token is created, so a
 * bad attachment sends nothing and leaves nothing to clean up. All-or-nothing, one clear message.
 *  - EdgeX documents: `attachment_document_ids`, resolved by the same resolveDocumentAttachments for every sender (same lead check, same
 *    access rules: counselor / branch scoping through assertDocumentVisible).
 *  - Computer files: read from the request into memory only (see device-attachments.ts); never stored anywhere.
 * Together they are at most 10 files and 15 MB. Logs counts and total bytes only, never names or contents.
 */
export async function resolveEmailAttachments(args: {
  db: ScopedClient;
  auth: AuthContext;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: Record<string, any>;
  deviceFiles: File[];
  /** The lead the email is about (the request's lead_id, or the reply thread's lead). */
  leadId: unknown;
}): Promise<EmailAttachments> {
  const { db, auth, body, deviceFiles, leadId } = args;

  const parsedIds = parseAttachmentIds(body.attachment_document_ids);
  if (!parsedIds.ok) {
    return {
      ok: false,
      response: parsedIds.field
        ? apiValidationError({ attachment_document_ids: [parsedIds.message] })
        : apiError(parsedIds.code, parsedIds.message, parsedIds.status),
    };
  }

  const device = await prepareDeviceAttachments(deviceFiles);
  if (!device.ok) {
    logger.warn({ code: device.code, requested: deviceFiles.length }, "Email computer files rejected; nothing sent");
    return { ok: false, response: apiError(device.code, device.message, device.status) };
  }

  let edgex: ResolvedAttachment[] = [];
  if (parsedIds.ids.length > 0) {
    if (!getFeatureAccess(auth.industryId, FEATURES.APPLICANT_DOCUMENTS)) return { ok: false, response: apiForbidden() };
    if (typeof leadId !== "string" || leadId === "") return { ok: false, response: apiNotFound("Attachment") };
    const resolved = await resolveDocumentAttachments(db, auth, { ids: parsedIds.ids, leadId });
    if (!resolved.ok) {
      logger.warn({ code: resolved.code, requested: parsedIds.ids.length }, "Email attachments rejected; nothing sent");
      return { ok: false, response: apiError(resolved.code, resolved.message, resolved.status) };
    }
    edgex = resolved.attachments;
  }

  const tooMuch = checkCombinedAttachments(edgex, device.attachments);
  if (tooMuch) {
    logger.warn({ code: tooMuch.code, ...attachmentLogFields(edgex, device.attachments) }, "Email attachments rejected; nothing sent");
    return { ok: false, response: apiError(tooMuch.code, tooMuch.message, tooMuch.status) };
  }

  if (edgex.length + device.attachments.length > 0) {
    logger.info(
      { ...attachmentLogFields(edgex, device.attachments), fromEdgex: edgex.length, fromComputer: device.attachments.length },
      "Email attachments resolved",
    );
  }
  return { ok: true, edgex, computer: device.attachments };
}
