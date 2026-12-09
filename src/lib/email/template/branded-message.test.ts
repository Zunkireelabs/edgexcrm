import { describe, it, expect } from "vitest";
import {
  brandedFooterHtml,
  brandedHeaderHtml,
  normalizeHex,
  renderBrandedMessage,
  type BrandedBrand,
} from "./branded-message";

const BRAND: BrandedBrand = {
  name: "Admizz Education",
  logoUrl: "https://cdn.example.com/logo.png",
  color: "#0D1282",
  accent: "#FDED22",
  helpEmail: "hello@admizz.com",
  footerStyle: "education",
};
const html = (over: Partial<BrandedBrand> = {}, bodyHtml = "<p>Hello</p>") => renderBrandedMessage({ bodyHtml, brand: { ...BRAND, ...over } });

describe("normalizeHex", () => {
  it("accepts #RRGGBB and #RGB, upper-cased; rejects everything else", () => {
    expect(normalizeHex("#0d1282")).toBe("#0D1282");
    expect(normalizeHex(" #abc ")).toBe("#AABBCC");
    for (const bad of ["red", "#12", "#12345", "#1234567", "0D1282", "#0D12; background:url(x)", "", null, undefined]) {
      expect(normalizeHex(bad as string | null | undefined)).toBeNull();
    }
  });
});

describe("renderBrandedMessage: the layout", () => {
  it("puts the logo first, then the typed message, then the footer, in that order", () => {
    const out = html({}, "<p>MY-MESSAGE</p>");
    const logo = out.indexOf("https://cdn.example.com/logo.png");
    const msg = out.indexOf("MY-MESSAGE");
    const footer = out.indexOf("Have questions?");
    expect(logo).toBeGreaterThan(-1);
    expect(logo).toBeLessThan(msg);
    expect(msg).toBeLessThan(footer);
  });

  it("uses the typed message exactly as given (rich text is kept), and is a complete document", () => {
    const body = '<p>Hi <strong>Sita</strong></p><ul><li>One</li></ul><a href="https://x.test">link</a>';
    const out = html({}, body);
    expect(out).toContain(body);
    expect(out.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(out).toContain("</html>");
  });

  it("a 600px centred table that shrinks on a phone", () => {
    const out = html();
    expect(out).toContain('width="600"');
    expect(out).toContain("max-width:600px");
    expect(out).toContain("@media only screen and (max-width:620px)");
  });

  it("the colour bar is the main colour, with a short accent tab first", () => {
    const out = html();
    expect(out).toContain('bgcolor="#FDED22"');
    expect(out.match(/bgcolor="#0D1282"/g)?.length).toBeGreaterThanOrEqual(2); // bar + footer
  });

  it("without an accent there is no accent tab, only the main colour", () => {
    const out = html({ accent: null });
    expect(out).not.toContain("#FDED22");
    expect(out).toContain("background:#0D1282");
  });
});

describe("renderBrandedMessage: logo", () => {
  it("shows the https logo with the company name as alt text", () => {
    const out = html();
    expect(out).toContain('<img src="https://cdn.example.com/logo.png" alt="Admizz Education"');
  });

  it.each([
    ["no logo", null],
    ["an http logo (mail apps block it)", "http://cdn.example.com/logo.png"],
    ["a javascript: URL", "javascript:alert(1)"],
    ["a data: URL", "data:image/png;base64,AAAA"],
    ["garbage", "not a url"],
  ])("falls back to the company name as a wordmark for %s", (_label, logoUrl) => {
    const out = html({ logoUrl });
    expect(out).not.toContain("<img");
    expect(out).toContain(">Admizz Education</span>");
  });
});

describe("renderBrandedMessage: footer", () => {
  it("is the company name and 'Have questions? Get in touch or email <address>.' with a mailto link, in white on a dark colour", () => {
    const out = brandedFooterHtml(BRAND);
    expect(out).toContain("Admizz Education");
    expect(out).toContain('Have questions? Get in touch or email <a href="mailto:hello@admizz.com"');
    expect(out).toContain("color:#FFFFFF");
    expect(out).toContain("color:#FDED22"); // the accent colours the link on a dark footer
  });

  it("leaves the help line out when there is no address, or it is not an email", () => {
    for (const helpEmail of [null, "", "not-an-email", 'a@b.com"><script>']) {
      expect(brandedFooterHtml({ ...BRAND, helpEmail })).not.toContain("Have questions?");
      expect(brandedFooterHtml({ ...BRAND, helpEmail })).not.toContain("mailto:");
    }
    expect(brandedFooterHtml({ ...BRAND, helpEmail: null })).toContain("Admizz Education");
  });

  it("stays readable on a light colour: dark text, and the accent is not used for the link", () => {
    const out = brandedFooterHtml({ ...BRAND, color: "#FFE066", accent: "#FDED22" });
    expect(out).toContain("color:#111827");
    expect(out).not.toContain("color:#FFFFFF");
    expect(out).not.toMatch(/<a [^>]*color:#FDED22/);
  });
});

describe("renderBrandedMessage: nothing a company or lead types can break out of the layout", () => {
  it("escapes the name everywhere", () => {
    const out = html({ name: '<script>alert(1)</script>"' , logoUrl: null });
    expect(out).not.toContain("<script>alert(1)</script>");
    expect(out).toContain("&lt;script&gt;");
  });

  it("escapes the help address", () => {
    const out = brandedFooterHtml({ ...BRAND, helpEmail: "a&b@x.com" });
    expect(out).toContain("a&amp;b@x.com");
  });

  it("an attribute-breaking logo URL cannot inject markup", () => {
    const out = html({ logoUrl: 'https://x.test/a.png"><script>alert(1)</script>' });
    expect(out).not.toContain("<script>alert(1)</script>");
  });

  it("an invalid colour never reaches a style attribute: the default blue is used", () => {
    const out = html({ color: "red;background:url(javascript:alert(1))", accent: "#12; x" });
    expect(out).not.toContain("javascript:");
    expect(out).not.toContain("red;");
    expect(out).toContain("#0A6CFF");
  });
});

describe("fragments for the pop-up", () => {
  it("header and footer are stand-alone tables, not documents", () => {
    for (const frag of [brandedHeaderHtml(BRAND), brandedFooterHtml(BRAND)]) {
      expect(frag.startsWith("<table")).toBe(true);
      expect(frag).not.toContain("<html");
      expect(frag).not.toContain("<body");
    }
  });

  it("they are the same pieces the sent email contains", () => {
    const sent = html();
    const hdr = brandedHeaderHtml(BRAND).replace(/^<table[^>]*>/, "").replace(/<\/table>$/, "");
    const ftr = brandedFooterHtml(BRAND).replace(/^<table[^>]*>/, "").replace(/<\/table>$/, "");
    expect(sent).toContain(hdr);
    expect(sent).toContain(ftr);
  });
});


import { brandedReplyHeaderHtml, brandedReplyTailHtml, renderBrandedReply } from "./branded-message";

describe("renderBrandedReply (the light look for replies)", () => {
  const brand = { name: "Admizz Education", logoUrl: "https://cdn.example.com/logo.png", color: "#0D1282", accent: "#FDED22", helpEmail: "hello@admizz.com", footerStyle: "education" as const };
  const reply = (over: Record<string, unknown> = {}) =>
    renderBrandedReply({ bodyHtml: "<p>Hi Sita, thanks for the documents.</p>", brand, senderName: "Manish Sharma", mailingAddress: "Putalisadak, Kathmandu", title: "Re: Documents", ...over });

  it("has a small logo, the message as typed, the signature (initials, name, company) and a thin footer", () => {
    const { html, text } = reply();
    expect(html).toContain('src="https://cdn.example.com/logo.png"');
    expect(html).toContain("height:32px");
    expect(html).toContain("<p>Hi Sita, thanks for the documents.</p>");
    expect(html).toContain(">MS<");
    expect(html).toContain("Manish Sharma");
    expect(html).toContain('href="mailto:hello@admizz.com"');
    expect(html).not.toContain("Putalisadak, Kathmandu"); // EDGEX-237: the address is no longer printed in the footer
    expect(text).not.toContain("Putalisadak");
    expect(text).toContain("Hi Sita, thanks for the documents.");
    expect(text).toContain("Manish Sharma");
    expect(text).toContain("hello@admizz.com");
  });

  it("has no banner, colour bar, heading or button, and is email-safe and small", () => {
    const { html } = reply();
    expect(html).not.toMatch(/<svg|data:|<h1|<h2|email-assets|height="5"/i);
    for (const m of html.matchAll(/<img[^>]*\ssrc="([^"]*)"/gi)) expect(m[1]).toMatch(/^https:\/\//);
    expect(Buffer.byteLength(html)).toBeLessThan(10 * 1024);
  });

  it("falls back to the name as text without a logo, and to 'The {company} team' without a sender name", () => {
    const { html, text } = reply({ brand: { ...brand, logoUrl: null }, senderName: null });
    expect(html).not.toContain("<img");
    expect(html).toContain("The Admizz Education team");
    expect(text).toContain("The Admizz Education team");
    expect(html).not.toContain(">MS<");
  });

  it("escapes every brand value and refuses a non-https logo", () => {
    const { html } = reply({ brand: { ...brand, name: "<script>x</script>", logoUrl: "http://insecure.example/x.png", helpEmail: "not-an-email" } });
    expect(html).not.toContain("<script>x");
    expect(html).not.toContain("insecure.example");
    expect(html).not.toContain("mailto:not-an-email");
  });

  it("the live frame fragments are the very pieces the sent email is built from", () => {
    const { html } = reply();
    expect(html).toContain(brandedReplyHeaderHtml(brand).replace(/^<table[^>]*>|<\/table>$/g, ""));
    expect(html).toContain(brandedReplyTailHtml({ brand, senderName: "Manish Sharma", mailingAddress: "Putalisadak, Kathmandu" }).replace(/^<table[^>]*>|<\/table>$/g, ""));
  });
});

import { CLASSIC_CASES } from "./classic-cases";
import golden from "./fixtures/classic-249b8583.json";
import { footerBodyText, websiteText, renderBrandedMessage as renderMsg } from "./branded-message";
import { toPlain } from "./to-plain";

describe("footer links (EDGEX-212)", () => {
  const base = { name: "Admizz Education", logoUrl: null, color: "#0D1282", accent: null, helpEmail: "hello@admizz.com", footerStyle: "education" as const };
  const all = {
    website: "https://www.admizzeducation.com", facebook: "https://facebook.com/admizz", instagram: "https://instagram.com/admizz",
    linkedin: "https://linkedin.com/company/admizz", youtube: "https://youtube.com/@admizz", tiktok: "https://tiktok.com/@admizz", x: "https://x.com/admizz",
    privacy: "https://admizzeducation.com/privacy", terms: "https://admizzeducation.com/terms",
  };
  const ICONS = "https://edgex.example.com/email/social";

  it("no links = exactly today's footer, with or without the new fields set", () => {
    const today = brandedFooterHtml(base);
    expect(brandedFooterHtml({ ...base, links: null, iconBase: ICONS })).toBe(today);
    expect(brandedFooterHtml({ ...base, links: {}, iconBase: null })).toBe(today);
    expect(renderMsg({ bodyHtml: "<p>Hi</p>", brand: { ...base, links: null } })).toBe(renderMsg({ bodyHtml: "<p>Hi</p>", brand: base }));
  });

  it("shows every filled link: icons with alt text, the website host, Privacy Policy | Terms of Service", () => {
    const html = brandedFooterHtml({ ...base, links: all, iconBase: ICONS });
    for (const n of ["Facebook", "Instagram", "LinkedIn", "YouTube", "TikTok", "X"]) expect(html).toContain(`alt="${n}"`);
    expect(html).toContain(`${ICONS}/facebook.png`); // dark footer: white glyphs
    expect(html).toContain('width="24" height="24"');
    expect(html).toContain('href="https://facebook.com/admizz"');
    expect(html).toContain(">www.admizzeducation.com</a>");
    expect(html).toContain("Privacy Policy");
    expect(html).toContain("Terms of Service");
    expect(html).not.toMatch(/<svg|flex|background-image/);
  });

  it("a light footer colour uses the dark icon set", () => {
    const html = brandedFooterHtml({ ...base, color: "#FDED22", links: { facebook: all.facebook }, iconBase: ICONS });
    expect(html).toContain(`${ICONS}/facebook-dark.png`);
  });

  it("shows only what is filled in", () => {
    const html = brandedFooterHtml({ ...base, links: { website: all.website }, iconBase: ICONS });
    expect(html).not.toContain("<img");
    expect(html).not.toContain("Privacy Policy");
    expect(html).toContain("www.admizzeducation.com");
  });

  it("drops a bad URL (http, javascript:) and escapes what it keeps", () => {
    const html = brandedFooterHtml({ ...base, links: { facebook: "http://facebook.com/x", website: 'javascript:alert(1)', x: 'https://x.com/a"onmouseover="alert(1)' } as never, iconBase: ICONS });
    expect(html).not.toContain("facebook.com");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain('"onmouseover=');
  });

  it("an icon base that is not https (e.g. localhost) gives text links, never an <img>", () => {
    for (const iconBase of [null, undefined, "http://localhost:3000/email/social"]) {
      const html = brandedFooterHtml({ ...base, links: { facebook: all.facebook, x: all.x }, iconBase });
      expect(html).not.toContain("<img");
      expect(html).toContain(">Facebook</a>");
      expect(html).toContain(">X</a>");
    }
  });

  it("plain text follows the HTML order: help, www.host, Follow us on:, socials, Privacy, Terms, the last line", () => {
    expect(footerBodyText({ ...base, links: all })).toEqual([
      "Have questions? Get in touch or email hello@admizz.com.", "www.admizzeducation.com", "Follow us on:",
      "Facebook: https://facebook.com/admizz", "Instagram: https://instagram.com/admizz", "LinkedIn: https://linkedin.com/company/admizz",
      "YouTube: https://youtube.com/@admizz", "TikTok: https://tiktok.com/@admizz", "X: https://x.com/admizz",
      "Privacy Policy: https://admizzeducation.com/privacy", "Terms of Service: https://admizzeducation.com/terms",
      "You received this email because you're in touch with Admizz Education about studying abroad.",
    ]);
    expect(footerBodyText({ ...base, helpEmail: null })).toEqual(["You received this email because you're in touch with Admizz Education about studying abroad."]);
    expect(toPlain(brandedFooterHtml({ ...base, links: { facebook: all.facebook }, iconBase: ICONS }))).toContain("Facebook (https://facebook.com/admizz)");
  });

  it("the whole footer is one centred block, with or without links (EDGEX-212 step e)", () => {
    for (const links of [null, all]) {
      const html = brandedFooterHtml({ ...base, links, iconBase: ICONS });
      expect(html).toContain('align="center"');
      expect(html).toContain("text-align:center");
      expect(html).toContain("Admizz Education");
      expect(html).toContain("Have questions? Get in touch or email");
      expect(html).not.toMatch(/flex/);
    }
    expect(brandedFooterHtml({ ...base, links: all, iconBase: ICONS })).toMatch(/<table[^>]*align="center"[^>]*margin-left:auto/);
  });
});

describe("EDGEX-237: the footer in Admizz's wording (company email footer)", () => {
  const base = { name: "Admizz Education", logoUrl: null, color: "#0D1282", accent: "#FDED22", helpEmail: "hello@admizz.com", footerStyle: "education" as const };
  const links = {
    website: "https://admizzeducation.com/", facebook: "https://facebook.com/admizz", instagram: "https://instagram.com/admizz",
    privacy: "https://admizzeducation.com/privacy", terms: "https://admizzeducation.com/terms",
  };
  const ICONS = "https://edgex.example.com/email/social";
  const full = { ...base, links, iconBase: ICONS };

  it("1: help sentence, www.host, Follow us on:, icons, Privacy, Terms, last line, in that order", () => {
    const h = brandedFooterHtml(full);
    const at = [
      h.indexOf("Have questions? Get in touch or email"), h.indexOf(">www.admizzeducation.com<"), h.indexOf("Follow us on:"),
      h.indexOf("<img"), h.indexOf("Privacy Policy"), h.indexOf("Terms of Service"), h.indexOf("You received this email because"),
    ];
    expect(at.every((n) => n > -1)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(h).toContain("Get in touch or email <a href=\"mailto:hello@admizz.com\"");
    expect(h).toMatch(/hello@admizz\.com<\/a>\.<\/div>/); // full stop after the link
    expect(h).toContain("in touch with Admizz Education about studying abroad.");
  });
  it("2: no help email = no 'Have questions' text and no mailto", () => {
    for (const helpEmail of [null, "", "nope"]) {
      const h = brandedFooterHtml({ ...full, helpEmail });
      expect(h).not.toContain("Have questions");
      expect(h).not.toContain("mailto:");
    }
  });
  it("3: no social links = no 'Follow us on:' (website and legal still show)", () => {
    const h = brandedFooterHtml({ ...base, links: { website: links.website, privacy: links.privacy }, iconBase: ICONS });
    expect(h).not.toContain("Follow us on:");
    expect(h).not.toContain("<img");
    expect(h).toContain("www.admizzeducation.com");
    expect(h).toContain("Privacy Policy");
  });
  it("4: the website reads www.host: no scheme, no slash, no double www", () => {
    expect(websiteText("https://admizzeducation.com/")).toBe("www.admizzeducation.com");
    expect(websiteText("https://www.x.com")).toBe("www.x.com");
    expect(websiteText("https://www.admizzeducation.com/en?x=1")).toBe("www.admizzeducation.com");
    expect(brandedFooterHtml(full)).not.toContain(">https://");
  });
  it("6: 'Need help? Write to' appears nowhere", () => {
    expect(brandedFooterHtml(full)).not.toContain("Need help");
    expect(footerBodyText(full).join("\n")).not.toContain("Need help");
  });
  it("8: a company name with & and < is escaped in the last line", () => {
    const h = brandedFooterHtml({ ...full, name: "A&B <Edu>" });
    expect(h).toContain("in touch with A&amp;B &lt;Edu&gt; about studying abroad.");
    expect(h).not.toContain("<Edu>");
  });
  it("9: the dark footer's links still use the accent colour; a light footer does not", () => {
    const dark = brandedFooterHtml(full);
    expect(dark).toMatch(/color:#FDED22;text-decoration:underline">hello@admizz\.com/);
    expect(dark).toMatch(/color:#FDED22;text-decoration:underline">www\.admizzeducation\.com/);
    const light = brandedFooterHtml({ ...full, color: "#FFE066" });
    expect(light).not.toContain("#FDED22");
  });
  it("5: a mailing address set on a reply appears in neither the HTML nor the text of the reply footer", () => {
    const { html, text } = renderBrandedReply({ bodyHtml: "<p>Hi</p>", brand: full, senderName: "Manish", mailingAddress: "Putalisadak, Kathmandu" });
    expect(html).not.toContain("Putalisadak");
    expect(text).not.toContain("Putalisadak");
    expect(html).toContain("hello@admizz.com");
    expect(text).toContain("Admizz Education · hello@admizz.com");
  });
});

describe("EDGEX-237 fix round 1: every non-education tenant keeps today's footers exactly", () => {
  const cases = CLASSIC_CASES;
  // Missing field, "classic", and an explicit non-education brand must all give the 249b8583 output, byte for byte.
  for (const style of [undefined, "classic"] as const) {
    it(`footerStyle ${String(style)}: company footer, message, reply tail and reply equal the stored 249b8583 output`, () => {
      cases.forEach((c, i) => {
        const brand = { ...c.brand, ...(style ? { footerStyle: style } : {}) };
        expect(brandedFooterHtml(brand)).toBe(golden[i].footer);
        expect(renderMsg({ bodyHtml: "<p>Hi</p>", brand, title: "T" })).toBe(golden[i].message);
        expect(brandedReplyTailHtml({ brand, senderName: "Manish", mailingAddress: c.address })).toBe(golden[i].replyTail);
        expect(renderBrandedReply({ bodyHtml: "<p>Hi</p>", brand, senderName: "Manish", mailingAddress: c.address, title: "Re" })).toEqual(golden[i].reply);
      });
    });
  }
  it("never says 'studying abroad' or 'Follow us on:'; says 'Need help? Write to'; the reply keeps the mailing address (HTML and text)", () => {
    for (const c of cases) {
      const f = brandedFooterHtml(c.brand);
      expect(f).not.toContain("studying abroad");
      expect(f).not.toContain("Follow us on:");
      expect(f).not.toContain("Have questions?");
      if (c.brand.helpEmail) expect(f).toContain("Need help? Write to");
      if (c.address) {
        const r = renderBrandedReply({ bodyHtml: "<p>Hi</p>", brand: c.brand, senderName: "M", mailingAddress: c.address });
        expect(r.html).toContain(c.address.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;"));
        expect(r.text).toContain(c.address);
      }
    }
  });
  it("education brand still gets the new footer and no address in the reply", () => {
    const b = { ...cases[1].brand, footerStyle: "education" as const };
    expect(brandedFooterHtml(b)).toContain("studying abroad");
    expect(brandedFooterHtml(b)).not.toContain("Need help");
    expect(renderBrandedReply({ bodyHtml: "<p>Hi</p>", brand: b, senderName: "M", mailingAddress: "12 King St" }).html).not.toContain("12 King St");
  });
});
