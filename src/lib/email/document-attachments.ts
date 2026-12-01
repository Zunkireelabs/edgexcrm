import type { AuthContext } from "@/lib/api/auth";
import type { ScopedClient } from "@/lib/supabase/scoped";
import { assertDocumentVisible } from "@/lib/documents/access";
import { getDocumentStorageProvider } from "@/lib/documents/storage/r2-provider";
import type { ApplicantDocumentVersionRow } from "@/lib/documents/types";
import { MAX_EMAIL_ATTACHMENTS, MAX_EMAIL_ATTACHMENT_TOTAL_BYTES, MAX_EMAIL_ATTACHMENT_TOTAL_LABEL } from "./attachment-limits";

export interface ResolvedAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

export type AttachmentFailure = { ok: false; status: number; code: string; message: string; field?: boolean };
export type ParsedAttachmentIds = { ok: true; ids: string[] } | AttachmentFailure;
export type ResolvedAttachments = { ok: true; attachments: ResolvedAttachment[] } | AttachmentFailure;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND: AttachmentFailure = { ok: false, status: 404, code: "NOT_FOUND", message: "Attachment not found" };

/** attachment_document_ids from the request: absent/empty -> []; otherwise an array of UUID strings, deduped, at most MAX. */
export function parseAttachmentIds(raw: unknown): ParsedAttachmentIds {
  if (raw === undefined || raw === null) return { ok: true, ids: [] };
  if (!Array.isArray(raw) || !raw.every((v) => typeof v === "string" && UUID.test(v))) {
    return { ok: false, status: 400, code: "VALIDATION_ERROR", field: true, message: "attachment_document_ids must be an array of document ids" };
  }
  const ids = [...new Set(raw as string[])];
  if (ids.length > MAX_EMAIL_ATTACHMENTS) {
    return { ok: false, status: 400, code: "TOO_MANY_ATTACHMENTS", message: `You can attach up to ${MAX_EMAIL_ATTACHMENTS} files` };
  }
  return { ok: true, ids };
}

const tooLarge = (): AttachmentFailure => ({
  ok: false, status: 400, code: "ATTACHMENTS_TOO_LARGE", message: `Attachments can total at most ${MAX_EMAIL_ATTACHMENT_TOTAL_LABEL}`,
});

/**
 * Loads the bytes of the lead's saved documents. All-or-nothing: any document that is not visible, belongs to another
 * lead / tenant, is deleted or unknown gives the same "not found"; any storage failure fails the whole thing. Sizes are
 * checked from the records BEFORE reading and again on the real bytes. Never logs names or content.
 */
export async function resolveDocumentAttachments(
  db: ScopedClient,
  auth: AuthContext,
  input: { ids: string[]; leadId: string },
): Promise<ResolvedAttachments> {
  const resolved: { filename: string; storageKey: string; contentType: string; declaredSize: number }[] = [];
  let declaredTotal = 0;
  for (const id of input.ids) {
    const found = await assertDocumentVisible(db, auth, id);
    if (!found || found.document.lead_id !== input.leadId || !found.document.current_version_id) return NOT_FOUND;
    const { data } = await db
      .from("applicant_document_versions")
      .select("*")
      .eq("id", found.document.current_version_id)
      .maybeSingle();
    const version = (data as unknown as ApplicantDocumentVersionRow | null) ?? null;
    if (!version || version.document_id !== found.document.id) return NOT_FOUND;
    const declaredSize = Number(version.file_size ?? found.document.file_size) || 0;
    declaredTotal += declaredSize;
    if (declaredTotal > MAX_EMAIL_ATTACHMENT_TOTAL_BYTES) return tooLarge();
    resolved.push({
      filename: found.document.original_filename || found.document.name,
      storageKey: version.storage_key,
      contentType: version.mime_type || found.document.mime_type || "application/octet-stream",
      declaredSize,
    });
  }

  const attachments: ResolvedAttachment[] = [];
  let actualTotal = 0;
  const storage = getDocumentStorageProvider();
  for (const r of resolved) {
    let bytes: Uint8Array;
    try {
      bytes = await storage.getBytes(r.storageKey);
    } catch {
      return { ok: false, status: 502, code: "ATTACHMENT_READ_FAILED", message: "Couldn't read an attachment. Nothing was sent." };
    }
    actualTotal += bytes.byteLength;
    if (actualTotal > MAX_EMAIL_ATTACHMENT_TOTAL_BYTES) return tooLarge();
    attachments.push({ filename: r.filename, content: Buffer.from(bytes), contentType: r.contentType });
  }
  return { ok: true, attachments };
}
