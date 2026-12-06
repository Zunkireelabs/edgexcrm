/**
 * Limits for attaching files to an email: the lead's saved documents (EDGEX-183) AND files picked from the computer (EDGEX-202).
 * One place, read by the compose dialog AND the send route. EdgeX documents and computer files are counted together.
 *
 * 15 MB raw is about 20 MB once base64-encoded in the MIME message, safely under the 25 MB most mail providers (Gmail) accept for
 * an incoming message. Do not raise it without checking that.
 */
export const MAX_EMAIL_ATTACHMENTS = 10;
export const MAX_EMAIL_ATTACHMENT_TOTAL_BYTES = 15 * 1024 * 1024;
export const MAX_EMAIL_ATTACHMENT_TOTAL_LABEL = "15 MB";

/**
 * What a file picked from the computer may be. Checked on the server by extension AND MIME type (the browser check is only for
 * instant feedback): a file renamed to .pdf whose MIME type says something else is refused.
 */
const ALLOWED_DEVICE_FILE_TYPES: Record<string, string[]> = {
  pdf: ["application/pdf"],
  doc: ["application/msword"],
  docx: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  xls: ["application/vnd.ms-excel"],
  xlsx: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ppt: ["application/vnd.ms-powerpoint"],
  pptx: ["application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  jpg: ["image/jpeg"],
  jpeg: ["image/jpeg"],
  png: ["image/png"],
  webp: ["image/webp"],
  // Some systems (Windows Chrome) give no MIME type for HEIC; an empty type is accepted for this one extension only.
  heic: ["image/heic", "image/heif", ""],
  txt: ["text/plain"],
  // Windows reports CSV as an Excel type.
  csv: ["text/csv", "application/csv", "text/x-csv", "application/vnd.ms-excel"],
};

/** The value for the file input's `accept` attribute. */
export const DEVICE_FILE_ACCEPT = Object.keys(ALLOWED_DEVICE_FILE_TYPES).map((ext) => `.${ext}`).join(",");

export const DEVICE_FILE_TYPES_LABEL = "PDF, Word, Excel, PowerPoint, JPG, PNG, WEBP, HEIC, TXT or CSV";

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot + 1).trim().toLowerCase();
}

/** null when allowed; otherwise a clear message for the user. Never includes file contents. */
export function deviceFileProblem(file: { name: string; type: string }): string | null {
  const allowedMimes = ALLOWED_DEVICE_FILE_TYPES[fileExtension(file.name)];
  if (!allowedMimes) return `"${file.name}" can't be attached. Allowed types: ${DEVICE_FILE_TYPES_LABEL}.`;
  if (!allowedMimes.includes((file.type ?? "").trim().toLowerCase())) {
    return `"${file.name}" doesn't look like a real ${fileExtension(file.name).toUpperCase()} file, so it can't be attached.`;
  }
  return null;
}

/** null when the whole set (EdgeX documents + computer files) is within the limits; otherwise one clear message. */
export function attachmentSetProblem(sizes: number[]): string | null {
  if (sizes.length > MAX_EMAIL_ATTACHMENTS) return `You can attach up to ${MAX_EMAIL_ATTACHMENTS} files.`;
  if (sizes.reduce((n, s) => n + s, 0) > MAX_EMAIL_ATTACHMENT_TOTAL_BYTES) return `Attachments can total at most ${MAX_EMAIL_ATTACHMENT_TOTAL_LABEL}.`;
  return null;
}
