// Plain text of an HTML fragment: shared by the ready-made email renderer and the light reply renderer (no imports, so no cycles).

/** Plain text of an HTML fragment (the text/plain part is built from the same content). */
export function toPlain(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, inner: string) => {
      const t = inner.replace(/<img[^>]*\balt="([^"]*)"[^>]*>/gi, "$1").replace(/<[^>]+>/g, "").trim();
      return href.startsWith("mailto:") || t === href ? t : `${t} (${href})`;
    })
    .replace(/<\/(p|div|tr|h1|h2|h3|li|table)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " ")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;|&#8199;|&#65279;|&#847;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/[ \t]{2,}/g, " ")
    .trim();
}
