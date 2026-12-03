/**
 * Limits for attaching a lead's saved documents to an email (EDGEX-183). One place, read by the compose dialog AND the
 * send route. 15 MB raw is about 20 MB once base64-encoded in the MIME message, safely under the 25 MB most mail
 * providers accept for an incoming message.
 */
export const MAX_EMAIL_ATTACHMENTS = 5;
export const MAX_EMAIL_ATTACHMENT_TOTAL_BYTES = 15 * 1024 * 1024;
export const MAX_EMAIL_ATTACHMENT_TOTAL_LABEL = "15 MB";
