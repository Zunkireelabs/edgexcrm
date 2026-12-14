import { describe, it, expect } from "vitest";
import { renderTemplateEmail, fillInsByPart, fillPlaceholders, missingByPart, unresolvedIn, type RenderInput } from "./render";
import { DESIGN_IDS, READY_EMAILS, type ReadyEmail } from "./templates";

const brand = {
  name: "Admizz Education", logoUrl: "https://cdn.example.com/logo.png", color: "#0D1475", accent: "#F2C230",
  helpEmail: "hello@admizz.com", mailingAddress: "Putalisadak, Kathmandu", assetBase: "https://app.example.com",
};
const values = {
  first_name: "Sita", last_name: "Sharma", university: "University of Melbourne", country: "Australia",
  course: "Master of IT", intake: "February 2027", counselor: "Rohan Karki", company: "Admizz Education",
};

const input = (design: (typeof DESIGN_IDS)[number], e: ReadyEmail, over: Partial<RenderInput> = {}): RenderInput => ({
  design,
  content: { eyebrow: e.eyebrow, heading: e.heading, bodyHtml: e.bodyHtml, ctaLabel: e.ctaLabel, ctaUrl: e.ctaLabel ? "https://example.com/go" : "", signoff: e.signoff, preheader: e.preheader },
  brand, facts: { university: values.university, country: values.country, course: values.course, intake: values.intake },
  step: e.step, showFacts: e.facts, icon: e.icon, banner: e.banner, sender: { name: "Rohan Karki" }, values, ...over,
});

describe("renderTemplateEmail: every design x every ready email", () => {
  for (const design of DESIGN_IDS) {
    for (const e of READY_EMAILS) {
      it(`${design} / ${e.id} is email-safe`, () => {
        const { html, text, unresolved } = renderTemplateEmail(input(design, e));
        expect(html).not.toMatch(/<svg/i);
        expect(html).not.toMatch(/data:/i);
        for (const m of html.matchAll(/<img[^>]*\ssrc="([^"]*)"/gi)) expect(m[1]).toMatch(/^https:\/\//);
        expect(html).not.toContain("{{");
        expect(unresolved).toEqual([]);
        // nothing internal
        expect(html).not.toMatch(/ADM-\d+/);
        expect(html).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
        expect(text.length).toBeGreaterThan(10);
        expect(text).not.toContain("{{");
        // Gmail clips a message at ~102 KB: stay well under it for every email in every design (Gmail and hello@ share the renderer).
        expect(Buffer.byteLength(html)).toBeLessThan(90 * 1024);
        expect(html).not.toContain("data-edit");
      });
    }
  }
});

describe("renderTemplateEmail details", () => {
  const visa = READY_EMAILS.find((e) => e.id === "visa")!;
  const blank = READY_EMAILS.find((e) => e.id === "blank")!;

  it("escapes eyebrow, heading and the button label; the button link must be https or mailto", () => {
    const out = renderTemplateEmail(input("clean", blank, {
      content: { ...input("clean", blank).content, eyebrow: "<b>x</b>", heading: "<img src=x onerror=1>", ctaLabel: "A<script>", ctaUrl: "https://ok.example.com/a" },
    }));
    expect(out.html).not.toContain("<img src=x");
    expect(out.html).not.toContain("<script>");
    expect(out.html).toContain("&lt;b&gt;x&lt;/b&gt;");
    const bad = renderTemplateEmail(input("clean", blank, { content: { ...input("clean", blank).content, ctaLabel: "Go", ctaUrl: "javascript:alert(1)" } }));
    expect(bad.html).not.toContain("javascript:");
    expect(bad.html).not.toContain(">Go<");
  });

  it("renders no button when the label or the link is empty", () => {
    const a = renderTemplateEmail(input("clean", visa, { content: { ...input("clean", visa).content, ctaUrl: "" } }));
    expect(a.html).not.toContain("Book pre-departure session");
    const b = renderTemplateEmail(input("clean", visa, { content: { ...input("clean", visa).content, ctaLabel: "" } }));
    expect(b.html).not.toContain("bgcolor=\"#0D1475\" style=\"background:#0D1475;border-radius:8px\"");
  });

  it("Your application panel: journey only where the ready email has a step, rows without a value are hidden", () => {
    expect(renderTemplateEmail(input("clean", visa)).html).toContain("Your application");
    const docs = READY_EMAILS.find((e) => e.id === "docs")!;
    expect(renderTemplateEmail(input("clean", docs)).html).not.toContain("Your application");
    const partial = renderTemplateEmail(input("clean", visa, { facts: { university: "UniX", country: "", course: null, intake: undefined } })).html;
    expect(partial).toContain("UniX");
    expect(partial).not.toContain(">Country<");
    const none = renderTemplateEmail(input("clean", READY_EMAILS.find((e) => e.id === "offer")!, { step: null, facts: {} })).html;
    expect(none).not.toContain("Your application");
  });

  it("reports placeholders the lead has no value for, and leaves them visible", () => {
    const out = renderTemplateEmail(input("clean", visa, { values: { ...values, university: "", country: undefined } }));
    expect(out.unresolved.sort()).toEqual(["country", "university"]);
    expect(out.html).toContain("{{university}}");
  });

  it("images are left out without a valid https asset base, and editable marks only appear in the preview", () => {
    const none = renderTemplateEmail(input("celebrate", visa, { brand: { ...brand, assetBase: "http://insecure.example.com" } }));
    expect(none.html).not.toContain("email-assets");
    const ok = renderTemplateEmail(input("celebrate", visa));
    expect(ok.html).toContain("https://app.example.com/api/public/email-assets/icon?name=plane");
    expect(renderTemplateEmail(input("clean", visa, { editable: true })).html).toContain('data-edit="heading"');
  });

  it("fillPlaceholders / unresolvedIn", () => {
    expect(fillPlaceholders("Hi {{ first_name }} {{x}}", { first_name: "A<" }, true)).toBe("Hi A&lt; {{x}}");
    expect(unresolvedIn("{{a}} {{b}}", { a: "1" })).toEqual(["b"]);
  });
});

describe("button colours", () => {
  it("the button is filled with the first colour and its label uses the second (celebration: gold button, navy text)", () => {
    const visa = READY_EMAILS.find((e) => e.id === "visa")!;
    const celebrate = renderTemplateEmail(input("celebrate", visa)).html;
    expect(celebrate).toMatch(/<td bgcolor="#F2C230" style="background:#F2C230;border-radius:8px"><a [^>]*color:#0D1475/);
    const clean = renderTemplateEmail(input("clean", visa)).html;
    expect(clean).toMatch(/<td bgcolor="#0D1475" style="background:#0D1475;border-radius:8px"><a [^>]*color:#ffffff/);
  });
});

describe("icon proportions", () => {
  it("the PNG is shown at 50% of its round <td bgcolor> circle, and asks the route for that size", () => {
    const visa = READY_EMAILS.find((e) => e.id === "visa")!;
    const html = renderTemplateEmail(input("celebrate", visa)).html; // celebration circle is 64px
    const m = html.match(/<td width="(\d+)" height="\d+" align="center" valign="middle" bgcolor="#F2C230"[^>]*><img src="[^"]*icon\?name=plane[^"]*size=(\d+)[^"]*" width="(\d+)"/);
    expect(m).not.toBeNull();
    const [, circle, size, shown] = m!;
    expect(Number(shown) / Number(circle)).toBe(0.5);
    expect(Number(size)).toBe(Number(shown));
    expect(html).not.toMatch(/icon\?[^"]*bg=/); // transparent PNG: the circle is the email's own colour
  });
});

describe("[[fill-in]] markers", () => {
  const offer = READY_EMAILS.find((e) => e.id === "offer")!;
  const reminder = READY_EMAILS.find((e) => e.id === "reminder")!;
  it("no ready email carries made-up dates or 'add … here' phrases any more", () => {
    for (const e of READY_EMAILS) expect(e.bodyHtml + e.heading + e.subject).not.toMatch(/Add the|Add place|00:00|MON|Weekday/);
  });
  it("are reported until replaced, then the email has none", () => {
    expect(renderTemplateEmail(input("clean", offer)).fillIns).toEqual(["deadline"]);
    expect(renderTemplateEmail(input("clean", reminder)).fillIns.sort()).toEqual(["day", "month", "place", "time", "weekday"]);
    const filled = renderTemplateEmail(input("clean", offer, { content: { ...input("clean", offer).content, bodyHtml: offer.bodyHtml.replace("[[deadline]]", "15 January 2027") } }));
    expect(filled.fillIns).toEqual([]);
    expect(filled.html).not.toContain("[[");
  });
  it("every email without markers renders no [[ at all", () => {
    for (const e of READY_EMAILS.filter((x) => !/\[\[/.test(x.bodyHtml))) {
      for (const d of DESIGN_IDS) expect(renderTemplateEmail(input(d, e)).html).not.toContain("[[");
    }
  });
});

describe("logo header and footer", () => {
  const blank = READY_EMAILS.find((e) => e.id === "blank")!;
  const wordmark = '<span style="font-family:Arial, Helvetica, sans-serif;font-size:16px;font-weight:bold;color:#10173A">Admizz Education</span>';
  for (const design of DESIGN_IDS) {
    it(`${design}: with a logo it is the logo ONLY (no wordmark beside it) and never has a fixed width`, () => {
      const html = renderTemplateEmail(input(design, blank)).html;
      expect(html).not.toContain(wordmark);
      const logos = [...html.matchAll(/<img[^>]*logo\.png[^>]*>/g)].map((m) => m[0]);
      expect(logos.length).toBeGreaterThan(0);
      for (const tag of logos) {
        expect(tag).not.toMatch(/\swidth="/);
        expect(tag).toContain("width:auto");
        expect(tag).toMatch(/max-width:(220|180)px/);
      }
    });
    it(`${design}: without a logo the company name is shown as text`, () => {
      const html = renderTemplateEmail(input(design, blank, { brand: { ...brand, logoUrl: null } })).html;
      expect(html).not.toMatch(/<img[^>]*logo/);
      if (design !== "note") expect(html).toContain(wordmark);
    });
  }
  it("celebration and centered card keep the logo centered", () => {
    for (const d of ["celebrate", "card"] as const) {
      expect(renderTemplateEmail(input(d, blank)).html).toMatch(/<td class="px" align="center"[^>]*><table[^>]*align="center"[^>]*><tr><td><img src="https:\/\/cdn\.example\.com\/logo\.png"/);
    }
  });
  it("Personal note: the logo sits above the footer text, not in a narrow side cell", () => {
    const html = renderTemplateEmail(input("note", blank)).html;
    expect(html).not.toMatch(/<td width="44"/);
    const i = html.indexOf("height:32px");
    expect(i).toBeGreaterThan(-1);
    expect(html.indexOf("Admizz Education", i)).toBeGreaterThan(i); // footer text after the logo
  });
});

describe("hidden preview line (preheader) never blocks", () => {
  const visa = READY_EMAILS.find((e) => e.id === "visa")!;
  const offer = READY_EMAILS.find((e) => e.id === "offer")!;
  const noPlaceholderInBody = (e: ReadyEmail) => ({ ...input("clean", e).content, bodyHtml: "<p>Hello</p>", heading: "Hello", eyebrow: "", ctaLabel: "" });
  it("every ready email has a placeholder-free fallback preview line", () => {
    for (const e of READY_EMAILS) expect(e.preheaderFallback).not.toContain("{{");
  });
  for (const e of [visa, offer]) {
    it(`${e.id}: a lead with no country / university, words replaced: nothing unresolved, the fallback preview line is used, no "{{"`, () => {
      const out = renderTemplateEmail(input("clean", e, { content: { ...noPlaceholderInBody(e), preheader: e.preheader, preheaderFallback: e.preheaderFallback }, values: { ...values, country: "", university: "" } }));
      expect(out.unresolved).toEqual([]);
      expect(out.html).toContain(e.preheaderFallback);
      expect(out.html).not.toContain("{{");
    });
    it(`${e.id}: with values the filled preview line is used`, () => {
      const out = renderTemplateEmail(input("clean", e, { content: { ...noPlaceholderInBody(e), preheader: e.preheader, preheaderFallback: e.preheaderFallback } }));
      expect(out.html).toContain(e.preheader.replace("{{country}}", "Australia").replace("{{university}}", "University of Melbourne"));
    });
  }
  it("an email with no preview line at all renders no hidden gap", () => {
    const blank = READY_EMAILS.find((x) => x.id === "blank")!;
    expect(renderTemplateEmail(input("clean", blank)).html).not.toContain("display:none;max-height:0");
  });
});

describe("journey connectors on narrow phones", () => {
  it("connector cells keep a minimum width so the lines never disappear", () => {
    const visa = READY_EMAILS.find((e) => e.id === "visa")!;
    const html = renderTemplateEmail(input("note", visa)).html;
    expect((html.match(/<td width="12" valign="top" style="min-width:12px;padding-top:12px">/g) ?? []).length).toBe(4);
    expect((html.match(/<td width="40" align="center" valign="top"/g) ?? []).length).toBe(5);
  });
});

describe("signature: the person who sends, never the company", () => {
  const visa = READY_EMAILS.find((e) => e.id === "visa")!;
  it("a sender with a name: initials badge + name on line 1, the company on line 2, no 'Counsellor' role", () => {
    const out = renderTemplateEmail(input("clean", visa, { sender: { name: "Manish Sharma" } }));
    expect(out.html).toContain(">MS<");
    expect(out.html).toContain("Manish Sharma");
    expect(out.html).not.toContain("Counsellor");
    expect(out.html).not.toContain(">AE<"); // the company's initials are never a person's badge
    expect(out.html).not.toContain("The Admizz Education team");
    expect(out.text).toContain("Manish Sharma, Admizz Education");
    expect(out.text).not.toContain("Counsellor");
  });
  it("a sender without a name: 'The {company} team', no initials badge, never the company in the person slot", () => {
    for (const d of DESIGN_IDS) {
      const out = renderTemplateEmail(input(d, visa, { sender: { name: null } }));
      expect(out.html).toContain("The Admizz Education team");
      expect(out.html).not.toContain('width="46" height="46"'); // no badge
      expect(out.text).toContain("The Admizz Education team");
    }
  });
});

describe("button while writing (editable) vs sent", () => {
  const visa = READY_EMAILS.find((e) => e.id === "visa")!;
  const noLink = (over: Partial<RenderInput> = {}) => input("clean", visa, { content: { ...input("clean", visa).content, ctaUrl: "" }, ...over });
  it("editable, label but no link: a dotted-outline button, editable label and the grey note", () => {
    const html = renderTemplateEmail(noLink({ editable: true })).html;
    expect(html).toContain("border:2px dotted");
    expect(html).toContain('data-edit="cta"');
    expect(html).toContain("Add a button link below, or this button won&#39;t be sent.");
    expect(html).toContain("Book pre-departure session");
  });
  it("editable with a valid link: the normal filled button, no note", () => {
    const html = renderTemplateEmail(input("clean", visa, { editable: true })).html;
    expect(html).not.toContain("border:2px dotted");
    expect(html).not.toContain("Add a button link below");
    expect(html).toMatch(/<td bgcolor="#0D1475" style="background:#0D1475;border-radius:8px"><a /);
  });
  it("sent / Preview (not editable): no link means no button and never the note; the Personal note link too", () => {
    for (const d of DESIGN_IDS) {
      const html = renderTemplateEmail(input(d, visa, { content: { ...input(d, visa).content, ctaUrl: "" } })).html;
      expect(html).not.toContain("Book pre-departure session");
      expect(html).not.toContain("Add a button link below");
      expect(html).not.toContain("dotted");
    }
  });
  it("Personal note: the draft link is outlined while writing", () => {
    const html = renderTemplateEmail(input("note", visa, { editable: true, content: { ...input("note", visa).content, ctaUrl: "" } })).html;
    expect(html).toContain("border:2px dotted");
    expect(html).toContain("Add a button link below");
  });
});

describe("missingByPart (where a missing {{token}} still is)", () => {
  const none = {};
  it("subject only", () => {
    expect(missingByPart({ subject: "Offer from {{university}}", heading: "Hello" }, none)).toEqual([{ name: "university", where: ["Subject"], keys: ["subject"] }]);
  });
  it("heading + body, in reading order, one entry per name", () => {
    const r = missingByPart({ subject: "Hi", heading: "From {{university}}", body: "<p>{{university}} and {{course}}</p>" }, none);
    expect(r).toEqual([
      { name: "university", where: ["Heading", "Message"], keys: ["heading", "body"] },
      { name: "course", where: ["Message"], keys: ["body"] },
    ]);
  });
  it("none when nothing is missing, and a present value is not missing", () => {
    expect(missingByPart({ subject: "Hi", body: "plain" }, none)).toEqual([]);
    expect(missingByPart({ subject: "{{university}}" }, { university: "UniX" })).toEqual([]);
    expect(missingByPart({ subject: "{{university}}" }, { university: "  " })).toHaveLength(1);
  });
  it("counsellor is reported like any other", () => {
    expect(missingByPart({ signoff: "{{counselor}}" }, none)).toEqual([{ name: "counselor", where: ["Sign-off"], keys: ["signoff"] }]);
  });
  it("the hidden preview line is not a part", () => {
    expect(missingByPart({ subject: "Hi", preheader: "{{university}}" } as never, none)).toEqual([]);
  });
  it("every ready email x every placeholder it uses (lead with no values): removing it everywhere clears it; only in the subject = [Subject]", () => {
    for (const e of READY_EMAILS) {
      const parts = { subject: e.subject, eyebrow: e.eyebrow, heading: e.heading, body: e.bodyHtml, cta: e.ctaLabel, signoff: e.signoff };
      const names = [...new Set(Object.values(parts).flatMap((v) => [...v.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1])))];
      for (const name of names) {
        const strip = (v: string) => v.replace(new RegExp(`\\{\\{\\s*${name}\\s*\\}\\}`, "g"), "");
        const all = Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, strip(v)]));
        expect(missingByPart(all, none).map((m) => m.name)).not.toContain(name);
        const subjectOnly = { ...all, subject: parts.subject };
        const hit = missingByPart(subjectOnly, none).find((m) => m.name === name);
        if (parts.subject.includes(`{{${name}}}`)) expect(hit?.where).toEqual(["Subject"]);
        else expect(hit).toBeUndefined();
      }
    }
  });
});

describe("fillInsByPart ([[fill-in]] markers and where they are)", () => {
  it("subject only / body / several in one part / none", () => {
    expect(fillInsByPart({ subject: "Visa [[date]]", body: "ok" })).toEqual([{ name: "date", where: ["Subject"], keys: ["subject"] }]);
    expect(fillInsByPart({ body: "<p>Accept by [[deadline]]</p>" })).toEqual([{ name: "deadline", where: ["Message"], keys: ["body"] }]);
    expect(fillInsByPart({ body: "[[day]] at [[time]], [[place]] and [[day]]" })).toEqual([
      { name: "day", where: ["Message"], keys: ["body"] },
      { name: "time", where: ["Message"], keys: ["body"] },
      { name: "place", where: ["Message"], keys: ["body"] },
    ]);
    expect(fillInsByPart({ subject: "Hi", body: "plain" })).toEqual([]);
  });
  it("every ready email: all its fill-ins are found, each with the right part", () => {
    for (const e of READY_EMAILS) {
      const parts = { subject: e.subject, eyebrow: e.eyebrow, heading: e.heading, body: e.bodyHtml, cta: e.ctaLabel, signoff: e.signoff };
      const labels = { subject: "Subject", eyebrow: "Label", heading: "Heading", body: "Message", cta: "Button text", signoff: "Sign-off" } as const;
      const expected = new Map<string, string[]>();
      for (const [k, v] of Object.entries(parts)) for (const m of v.matchAll(/\[\[\s*([^\]]{1,60}?)\s*\]\]/g)) {
        const w = expected.get(m[1].trim()) ?? [];
        if (!w.includes(labels[k as keyof typeof labels])) w.push(labels[k as keyof typeof labels]);
        expected.set(m[1].trim(), w);
      }
      const got = fillInsByPart(parts);
      expect(got.map((g) => g.name).sort()).toEqual([...expected.keys()].sort());
      for (const g of got) expect(g.where).toEqual(expected.get(g.name));
    }
  });
});

describe("footer links in every ready-made design (EDGEX-212)", () => {
  const links = {
    website: "https://www.admizzeducation.com", facebook: "https://facebook.com/admizz", instagram: "https://instagram.com/admizz",
    x: "https://x.com/admizz", privacy: "https://admizzeducation.com/privacy", terms: "https://admizzeducation.com/terms",
  };
  const ICONS = "https://app.example.com/email/social";
  const e = READY_EMAILS[0];

  for (const design of DESIGN_IDS) {
    it(`${design}: no links = the same email as without the fields`, () => {
      const base = renderTemplateEmail(input(design, e));
      for (const b of [{ ...brand, links: null, iconBase: ICONS }, { ...brand, links: {}, iconBase: null }]) {
        const r = renderTemplateEmail(input(design, e, { brand: b }));
        expect(r.html).toBe(base.html);
        expect(r.text).toBe(base.text);
      }
      expect(base.html).not.toContain("/email/social/");
    });

    it(`${design}: shows the icons, website and Privacy | Terms, with icons that fit the footer background`, () => {
      const { html, text } = renderTemplateEmail(input(design, e, { brand: { ...brand, links, iconBase: ICONS } }));
      for (const n of ["Facebook", "Instagram", "X"]) expect(html).toContain(`alt="${n}"`);
      expect(html).toContain("www.admizzeducation.com</a>");
      expect(html).toContain("Privacy Policy");
      expect(html).toContain("Terms of Service");
      for (const m of html.matchAll(/<img[^>]*\ssrc="([^"]*)"/gi)) expect(m[1]).toMatch(/^https:\/\//);
      // "letter" has the coloured footer (white glyphs); every other design has a light footer (dark glyphs).
      expect(html).toContain(design === "letter" ? `${ICONS}/facebook.png` : `${ICONS}/facebook-dark.png`);
      expect(text).toContain("Facebook: https://facebook.com/admizz");
      expect(text).toContain("Privacy Policy: https://admizzeducation.com/privacy");
      expect(Buffer.byteLength(html)).toBeLessThan(90 * 1024);
    });
  }

  it("a bad URL is dropped and non-https icon base gives text links", () => {
    const { html } = renderTemplateEmail(input(DESIGN_IDS[0], e, { brand: { ...brand, links: { facebook: "http://facebook.com/x", x: links.x } as never, iconBase: "http://localhost:3000/email/social" } }));
    expect(html).not.toContain("facebook.com/x");
    expect(html).not.toMatch(/localhost/);
    expect(html).toContain(">X</a>");
  });

  it("every design's footer block is centred, with or without links", () => {
    for (const design of DESIGN_IDS) for (const b of [brand, { ...brand, links, iconBase: ICONS }]) {
      const { html } = renderTemplateEmail(input(design, e, { brand: b }));
      expect(html).toContain("You received this email because you're in touch with Admizz Education about studying abroad.");
      expect(html).toMatch(/font-size:12px;line-height:19px;color:#[0-9A-Fa-f]{6};text-align:center/);
    }
  });
});

describe("EDGEX-237: the footer in Admizz's wording (template gallery footer)", () => {
  const links = {
    website: "https://admizzeducation.com/", facebook: "https://facebook.com/admizz", instagram: "https://instagram.com/admizz",
    privacy: "https://admizzeducation.com/privacy", terms: "https://admizzeducation.com/terms",
  };
  const ICONS = "https://app.example.com/email/social";
  const e = READY_EMAILS[0];
  const full: RenderInput["brand"] = { ...brand, links, iconBase: ICONS };
  const render = (design: (typeof DESIGN_IDS)[number], b: RenderInput["brand"]) => renderTemplateEmail(input(design, e, { brand: b }));
  const footerOf = (html: string) => html.slice(html.indexOf("Have questions?") - 400);

  for (const design of DESIGN_IDS) {
    it(`${design} 1: help sentence, www.host, Follow us on:, icons, Privacy, Terms, last line, in that order`, () => {
      const f = footerOf(render(design, full).html);
      const at = [f.indexOf("Have questions? Get in touch or email"), f.indexOf(">www.admizzeducation.com<"), f.indexOf("Follow us on:"), f.indexOf("<img"), f.indexOf("Privacy Policy"), f.indexOf("Terms of Service"), f.indexOf("You received this email because")];
      expect(at.every((n) => n > -1)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
      expect(f).toMatch(/hello@admizz\.com<\/a>\.<\/div>/);
    });
    it(`${design} 5/6: the mailing address and 'Need help? Write to' appear nowhere (HTML and text)`, () => {
      const { html, text } = render(design, full);
      expect(html).not.toContain("Putalisadak");
      expect(text).not.toContain("Putalisadak");
      expect(html).not.toContain("Need help");
      expect(text).not.toContain("Need help");
    });
  }
  it("2: no help email = no 'Have questions' text and no mailto in the footer", () => {
    for (const helpEmail of [null, "not-an-email"]) {
      const { html, text } = render("letter", { ...full, helpEmail });
      expect(html).not.toContain("Have questions");
      expect(html).not.toContain("mailto:");
      expect(text).not.toContain("Have questions");
    }
  });
  it("3: no social links = no 'Follow us on:'", () => {
    const { html, text } = render("letter", { ...full, links: { website: links.website, privacy: links.privacy } });
    expect(html).not.toContain("Follow us on:");
    expect(text).not.toContain("Follow us on:");
    expect(html).toContain("Privacy Policy");
  });
  it("4: the website reads www.host, never doubled", () => {
    expect(render("letter", full).html).toContain(">www.admizzeducation.com</a>");
    expect(render("letter", { ...full, links: { ...links, website: "https://www.x.com" } }).html).toContain(">www.x.com</a>");
    expect(render("letter", { ...full, links: { ...links, website: "https://www.x.com" } }).html).not.toContain("www.www.");
  });
  it("7: the plain text follows the order of the HTML", () => {
    const { text } = render("clean", full);
    const at = ["Admizz Education\nHave questions? Get in touch or email hello@admizz.com.", "www.admizzeducation.com", "Follow us on:", "Facebook: https://facebook.com/admizz", "Privacy Policy: https://admizzeducation.com/privacy", "Terms of Service: https://admizzeducation.com/terms", "You received this email because you're in touch with Admizz Education about studying abroad."]
      .map((l) => text.lastIndexOf(l));
    expect(at.every((n) => n > -1)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });
  it("8: a company name with & and < is escaped in the last line (HTML)", () => {
    const { html } = render("clean", { ...full, name: "A&B <Edu>" });
    expect(html).toContain("in touch with A&amp;B &lt;Edu&gt; about studying abroad.");
  });
  it("9: the dark footer (letter) uses the accent for its links; the light ones use the main colour", () => {
    const dark = footerOf(render("letter", full).html);
    expect(dark).toMatch(/color:#F2C230;text-decoration:underline">hello@admizz\.com/);
    const light = footerOf(render("clean", full).html);
    expect(light).toMatch(/color:#0D1475;text-decoration:underline">hello@admizz\.com/);
  });
  it("the gallery and company footers share one body: same lines, same order", () => {
    // Both call footerBody; the gallery footer's help/www/Follow/Privacy/Terms/last-line sequence is the company footer's.
    const gallery = render("clean", full).html.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
    expect(gallery).toContain("Have questions? Get in touch or email |hello@admizz.com|.|www.admizzeducation.com|Follow us on:");
  });
});
