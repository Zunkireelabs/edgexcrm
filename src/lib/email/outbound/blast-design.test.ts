// EDGEX-312: a designed campaign email has one Unsubscribe link inside the document, and unfinished words never go out.
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/email/template-brand", () => ({ resolveTenantTemplateBrand: vi.fn() }));

import { composeDesignedEmail, designProblem, type DesignedCampaign } from "./blast-design";
import { composeRecipientEmail } from "./compose";
import { injectUnsubscribe } from "./unsubscribe";
import { readDesign, type TemplateWords } from "@/lib/email/template-words";
import { DESIGN_IDS, readyEmail } from "@/industries/education-consultancy/features/email-templates/lib/templates";
import { renderTemplateEmail, UNSUBSCRIBE_SLOT } from "@/industries/education-consultancy/features/email-templates/lib/render";

const WORDS: TemplateWords = {
  design: "clean", eyebrow: "News", heading: "Hi {{first_name}}", body_html: "<p>{{company}} has news.</p>", cta_label: "Look", cta_url: "https://example.com", signoff: "Best,",
};
const designed = (over: Partial<TemplateWords> = {}): DesignedCampaign => ({
  words: { ...WORDS, ...over },
  brand: { name: "Acme Study", logoUrl: null, color: null, accent: null, helpEmail: null, mailingAddress: "1 High St", assetBase: null },
});
const URL = "https://app.example.com/e/u/abc";
const send = (html: string, url: string | null = URL) => injectUnsubscribe(html, url, { orgName: "Acme Study", mailingAddress: "1 High St" });
const count = (s: string, needle: string) => s.split(needle).length - 1;

describe("a designed campaign email", () => {
  it.each(DESIGN_IDS)("%s has exactly one Unsubscribe link, inside the document", (design) => {
    const html = send(composeDesignedEmail("Hello", designed({ design }), { first_name: "Sita" }).bodyHtml);
    expect(count(html, `href="${URL}"`)).toBe(1);
    expect(count(html, ">Unsubscribe</a>")).toBe(1);
    expect(html.indexOf(URL)).toBeLessThan(html.indexOf("</body>"));
    expect(html.endsWith("</html>")).toBe(true);
    expect(html).toContain("1 High St");
    expect(html).not.toContain(UNSUBSCRIBE_SLOT);
  });

  it("uses 'there' for a blank name and escapes a real one, in the subject and the email", () => {
    const blank = composeDesignedEmail("Hi {{first_name}} from {{company}}", designed(), { first_name: "  " });
    expect(blank.subject).toBe("Hi there from Acme Study");
    expect(blank.bodyHtml).toContain("Hi there");
    const odd = composeDesignedEmail("Hi", designed(), { first_name: "<b>Ram</b>" });
    expect(odd.bodyHtml).toContain("Hi &lt;b&gt;Ram&lt;/b&gt;");
    expect(odd.bodyHtml).not.toContain("<b>Ram</b>");
  });

  it("is the same from compose, which preview and send both call", () => {
    const lead = { first_name: "Sita" };
    expect(composeRecipientEmail("S", "<p>own</p>", lead, "Co", designed())).toEqual(composeDesignedEmail("S", designed(), lead));
    expect(composeRecipientEmail("S", "<p>own {{first_name}}</p>", lead, "Co").bodyHtml).toBe("<p>own Sita</p>");
  });

  it("shows the line without a link in a preview", () => {
    const html = send(composeDesignedEmail("S", designed(), {}).bodyHtml, null);
    expect(html).toContain("Unsubscribe</span> from these emails.");
    expect(html).not.toContain("/e/u/");
  });

  it("leaves one-to-one designed emails and own HTML as they were", () => {
    const one = renderTemplateEmail({
      design: "clean", content: { eyebrow: "", heading: "H", bodyHtml: "<p>b</p>", ctaLabel: "", ctaUrl: "", signoff: "", preheader: "" },
      brand: designed().brand, facts: {}, step: null, showFacts: false, icon: null, banner: false, sender: { name: null }, values: {},
    });
    expect(one.html).not.toContain("edgex:unsubscribe");
    expect(send("<p>x</p>")).toBe(
      '<p>x</p><div style="margin-top:24px;padding-top:16px;border-top:1px solid #e5e7eb;font-size:12px;color:#6b7280;"><div>Acme Study &middot; 1 High St</div>' +
      `<div><a href="${URL}" style="color:#6b7280;text-decoration:underline;">Unsubscribe</a> from these emails.</div></div>`,
    );
  });
});

describe("what blocks a design", () => {
  it("is nothing for complete words", () => expect(designProblem("Hi {{first_name}}", WORDS)).toBeNull());

  it.each([
    [{ heading: "Visit {{university}}" }, "{{university}} is still in: Heading."],
    [{ body_html: "<p>{{lead.city}}</p>" }, "{{lead.city}} is still in: Message."],
    [{ body_html: "<p>By [[deadline]]</p>" }, "Fill in: deadline (in Message)."],
    [{ cta_url: "www.example.com" }, "The button link must start with https:// or mailto:"],
    [{ body_html: "<p> </p>" }, "Write your message first."],
  ])("%o", (over, message) => {
    expect(designProblem("S", { ...WORDS, ...over })).toContain(message);
  });

  it("keeps only the words from a request: a brand sent by the browser is dropped", () => {
    const read = readDesign({ ...WORDS, brand: { name: "Someone else" }, sender: "x", cta_url: "htt" });
    expect(read).toEqual({ ok: true, words: { ...WORDS, cta_url: "htt" } });
    expect(readDesign({ ...WORDS, design: "neon" }).ok).toBe(false);
    expect(readDesign({ ...WORDS, heading: "x".repeat(301) }).ok).toBe(false);
  });
});

describe("starter words", () => {
  it("blocks the untouched starter and lets an edited one through", () => {
    const starter = { ...WORDS, heading: readyEmail("blank").heading, body_html: readyEmail("blank").bodyHtml };
    expect(designProblem("Hello", starter)).toBe("Write your message first.");
    // The editor may hand the same sentence back with other markup or spacing.
    expect(designProblem("Hello", { ...starter, body_html: "<div>Write your  message here.&nbsp;</div>" })).toBe("Write your message first.");
    expect(designProblem("Hello", { ...starter, body_html: "<p>Applications are open.</p>" })).toBeNull();
  });
});
