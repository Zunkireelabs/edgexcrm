import { apiError, apiValidationError } from "@/lib/api/response";
import {
  MAX_EMAIL_ATTACHMENTS,
  MAX_EMAIL_ATTACHMENT_TOTAL_BYTES,
  MAX_EMAIL_ATTACHMENT_TOTAL_LABEL,
  attachmentSetProblem,
  deviceFileProblem,
} from "./attachment-limits";
import type { AttachmentFailure, ResolvedAttachment } from "./document-attachments";

// Files picked from the computer (EDGEX-202). They travel with the send request as multipart/form-data and live only in memory for the
// length of that request: read, checked, attached to the email, dropped. They are NEVER written to R2, to disk or to the database.
// (What is recorded about a sent email is the file NAME, size and type: see attachmentRecords.)

/** Multipart framing and the JSON fields add a little on top of the files themselves. */
const MULTIPART_OVERHEAD_BYTES = 1024 * 1024;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SendBody = Record<string, any>;

export type SendRequest = { ok: true; body: SendBody; deviceFiles: File[] } | { ok: false; response: Response };

/**
 * Reads POST /api/v1/email/send. A plain JSON request (no computer files) is read exactly as before. A multipart request carries the
 * same JSON as a text field named "payload" plus the chosen files as repeated "files" fields.
 */
export async function readSendRequest(request: Request): Promise<SendRequest> {
  // Optional chaining: a bare `{ json }` stand-in for a request (older tests, tools) has no headers and is read as plain JSON.
  const contentType = request.headers?.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("multipart/form-data")) {
    return { ok: true, body: await request.json(), deviceFiles: [] };
  }

  // Refuse an oversized upload before reading it (the declared length is checked again on the real files below).
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_EMAIL_ATTACHMENT_TOTAL_BYTES + MULTIPART_OVERHEAD_BYTES) {
    return { ok: false, response: apiError("ATTACHMENTS_TOO_LARGE", `Attachments can total at most ${MAX_EMAIL_ATTACHMENT_TOTAL_LABEL}`, 413) };
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return { ok: false, response: apiValidationError({ body: ["The request could not be read"] }) };
  }

  const payload = form.get("payload");
  let body: unknown;
  try {
    body = typeof payload === "string" ? JSON.parse(payload) : null;
  } catch {
    body = null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, response: apiValidationError({ payload: ["payload must be a JSON object"] }) };
  }

  const entries = form.getAll("files");
  if (!entries.every((e): e is File => typeof e !== "string")) {
    return { ok: false, response: apiValidationError({ files: ["files must be files"] }) };
  }
  return { ok: true, body: body as SendBody, deviceFiles: entries };
}

/** A file name that is safe to put in a mail header: no path, no control characters, bounded length. */
export function safeAttachmentName(name: string): string {
  const cleaned = name.replace(/[\\/]/g, "_").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200);
  return cleaned || "attachment";
}

export type PreparedDeviceAttachments = { ok: true; attachments: ResolvedAttachment[] } | AttachmentFailure;

const fail = (status: number, code: string, message: string): AttachmentFailure => ({ ok: false, status, code, message });

/**
 * Checks computer files (count, each type by extension AND MIME, total size) and only then reads their bytes into memory.
 * All-or-nothing; the messages never contain file contents. Never logs names.
 */
export async function prepareDeviceAttachments(files: File[]): Promise<PreparedDeviceAttachments> {
  if (files.length === 0) return { ok: true, attachments: [] };
  if (files.length > MAX_EMAIL_ATTACHMENTS) return fail(400, "TOO_MANY_ATTACHMENTS", `You can attach up to ${MAX_EMAIL_ATTACHMENTS} files`);

  for (const file of files) {
    const problem = deviceFileProblem({ name: file.name, type: file.type });
    if (problem) return fail(400, "ATTACHMENT_TYPE_NOT_ALLOWED", problem);
    if (file.size === 0) return fail(400, "ATTACHMENT_EMPTY", `"${file.name}" is empty`);
  }
  if (attachmentSetProblem(files.map((f) => f.size))) {
    return fail(400, "ATTACHMENTS_TOO_LARGE", `Attachments can total at most ${MAX_EMAIL_ATTACHMENT_TOTAL_LABEL}`);
  }

  const attachments: ResolvedAttachment[] = [];
  let actualTotal = 0;
  for (const file of files) {
    const content = Buffer.from(await file.arrayBuffer());
    actualTotal += content.byteLength;
    if (actualTotal > MAX_EMAIL_ATTACHMENT_TOTAL_BYTES) {
      return fail(400, "ATTACHMENTS_TOO_LARGE", `Attachments can total at most ${MAX_EMAIL_ATTACHMENT_TOTAL_LABEL}`);
    }
    attachments.push({ filename: safeAttachmentName(file.name), content, contentType: file.type || "application/octet-stream" });
  }
  return { ok: true, attachments };
}

/** EdgeX documents + computer files together: at most 10 files and 15 MB, checked before anything is sent. */
export function checkCombinedAttachments(...groups: ResolvedAttachment[][]): AttachmentFailure | null {
  const all = groups.flat();
  const problem = attachmentSetProblem(all.map((a) => a.content.byteLength));
  if (!problem) return null;
  return all.length > MAX_EMAIL_ATTACHMENTS
    ? fail(400, "TOO_MANY_ATTACHMENTS", `You can attach up to ${MAX_EMAIL_ATTACHMENTS} files`)
    : fail(400, "ATTACHMENTS_TOO_LARGE", `Attachments can total at most ${MAX_EMAIL_ATTACHMENT_TOTAL_LABEL}`);
}

export interface AttachmentRecord {
  filename: string;
  size: number;
  content_type: string;
  source: "edgex" | "computer";
}

/** What is stored about a sent email's attachments: names, sizes, types and where they came from. NEVER the bytes. */
export function attachmentRecords(edgex: ResolvedAttachment[], computer: ResolvedAttachment[]): AttachmentRecord[] {
  const record = (a: ResolvedAttachment, source: AttachmentRecord["source"]): AttachmentRecord => ({
    filename: a.filename, size: a.content.byteLength, content_type: a.contentType, source,
  });
  return [...edgex.map((a) => record(a, "edgex")), ...computer.map((a) => record(a, "computer"))];
}

/** Counts only, for logs: never names or contents. */
export function attachmentLogFields(...groups: ResolvedAttachment[][]): { attachmentCount: number; totalBytes: number } {
  const all = groups.flat();
  return { attachmentCount: all.length, totalBytes: all.reduce((n, a) => n + a.content.byteLength, 0) };
}
