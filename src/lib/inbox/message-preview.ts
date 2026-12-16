// EDGEX-278: the one-line preview shown in the Inbox chat list. A caption/text wins; a photo or file
// with no text gets a plain label instead of an empty line.
const LABEL: Record<string, string> = { image: "Photo", video: "Video", audio: "Audio", sticker: "Sticker" };

export function messagePreview(
  text: string | null | undefined,
  attachments: { type: string; filename?: string | null }[] | null | undefined,
): string | null {
  const t = text?.trim();
  if (t) return t.slice(0, 200);
  const a = attachments?.[0];
  if (!a) return null;
  if (a.type === "document") return a.filename ? `Document · ${a.filename}`.slice(0, 200) : "Document";
  return LABEL[a.type] ?? "Attachment";
}
