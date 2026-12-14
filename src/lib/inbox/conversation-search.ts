// Inbox list search (EDGEX-218): filters the conversations already loaded in the browser. No server call.

type Row = Record<string, unknown>;

/** True when the search text is empty, or appears (any case) in the contact name, phone or last message preview. */
export function matchesSearch(row: Row, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const fields = [row.contact_display_name, row.contact_phone, row.last_message_preview];
  return fields.some((f) => typeof f === "string" && f.toLowerCase().includes(q));
}
