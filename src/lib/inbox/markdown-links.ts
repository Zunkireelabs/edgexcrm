// EDGEX-298: the AI's answer can carry "[title](https://…)" links (the knowledge-base article format). Shown raw they look broken, so the Inbox
// turns exactly that shape into a title link. https only, nothing else is interpreted, and the text never goes through innerHTML.
export type LinkPart = { text: string; url?: string };

const MARKDOWN_LINK = /\[([^\]\n]{1,200})\]\((https:\/\/[^\s)]{1,500})\)/g;

function httpsUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && u.hostname ? u.href : null;
  } catch {
    return null;
  }
}

export function splitMarkdownLinks(text: string): LinkPart[] {
  const parts: LinkPart[] = [];
  let last = 0;
  for (const m of text.matchAll(MARKDOWN_LINK)) {
    const url = httpsUrl(m[2]);
    if (!url) continue; // not a safe link: left as the plain text it was
    if (m.index > last) parts.push({ text: text.slice(last, m.index) });
    parts.push({ text: m[1], url });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts.length ? parts : [{ text }];
}
