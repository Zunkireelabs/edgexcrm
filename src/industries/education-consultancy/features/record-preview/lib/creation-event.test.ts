import { describe, it, expect } from "vitest";
import { affiliateLabel, heardFromLabel, creationDetailText, creationHow, ensureCreationEvent, isCreationAudit, pickCreationRow, splitReferrer } from "./creation-event";
import type { PreviewActivity } from "../use-preview-data";

const ev = (o: Partial<PreviewActivity>): PreviewActivity => ({
  id: "x", at: "2026-11-01T00:00:00Z", actor_id: null, actor_name: null, source: null, kind: "call", verb: "logged a call", object: null, snippet: null, ...o,
});
const OPTS = { createdAt: "2026-10-10T00:00:00Z", sourceLabel: "Facebook form" };

describe("ensureCreationEvent", () => {
  it("no audit creation row: one synthetic row from created_at, form as a system actor", () => {
    const out = ensureCreationEvent([], OPTS);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ kind: "created", verb: "created", at: OPTS.createdAt, actor_id: null, source: "Lead" });
  });

  it("brand-new lead with another event: that event + the creation", () => {
    expect(ensureCreationEvent([ev({ id: "a" })], OPTS).map((e) => e.kind).sort()).toEqual(["call", "created"]);
  });

  it("audit creation row present: no duplicate, keeps the creating user", () => {
    const audit = ev({ id: "l-1", kind: "created", actor_id: "u1", actor_name: "Binod", verb: "Lead created", at: "2026-10-10T00:00:01Z" });
    const out = ensureCreationEvent([audit, ev({ id: "a" })], OPTS);
    expect(out.filter((e) => e.kind === "created")).toHaveLength(1);
    expect(out.find((e) => e.kind === "created")).toMatchObject({ id: "l-1", actor_id: "u1", verb: "created the lead" });
  });

  it("two creation rows collapse to one, preferring the one with a person", () => {
    const out = ensureCreationEvent([ev({ id: "s", kind: "created", source: "Website" }), ev({ id: "p", kind: "created", actor_id: "u2" })], OPTS);
    expect(out.filter((e) => e.kind === "created").map((e) => e.id)).toEqual(["p"]);
  });

  it("no person and no source: says so instead of guessing 'Imported'", () => {
    const out = ensureCreationEvent([], { createdAt: OPTS.createdAt, sourceLabel: null, historyComplete: true });
    expect(out[0]).toMatchObject({ source: "Lead", verb: "created", object: "· Source: not recorded · Added by: not recorded" });
  });
});

describe("isCreationAudit", () => {
  it("plain create, first submission; not a re-submission or a stage move", () => {
    expect(isCreationAudit("created", {})).toBe(true);
    expect(isCreationAudit("submission", { is_first: { old: null, new: true } })).toBe(true);
    expect(isCreationAudit("submission", { is_first: { old: null, new: false } })).toBe(false);
    expect(isCreationAudit("stage", {})).toBe(false);
  });
});

describe("creationHow", () => {
  const ch = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { old: null, new: v }]));
  it("says how the lead came in, from the audit changes", () => {
    expect(creationHow(ch({ created_via: "manual" }))).toBe("manually");
    expect(creationHow(ch({ created_via: "public_form", form_name: "UK Intake" }))).toBe("via the UK Intake form");
    expect(creationHow(ch({ created_via: "public_form" }))).toBe("via a form");
    expect(creationHow(ch({ created_via: "public_api" }))).toBe("via the API");
    expect(creationHow(ch({ created_via: "integration" }))).toBe("via an integration");
  });
  it("names the chat a lead came from; any other source value says nothing", () => {
    expect(creationHow(ch({ source: "whatsapp_chat" }))).toBe("from WhatsApp message");
    expect(creationHow(ch({ source: "website_chat" }))).toBe("from website chat");
    expect(creationHow(ch({ source: "inbox_chat" }))).toBeNull();
    expect(creationHow(ch({ source: "WhatsApp" }))).toBeNull();
    expect(creationHow(ch({ created_via: "manual", source: "whatsapp_chat" }))).toBe("manually");
    expect(creationHow(ch({ created_via: "public_api", source: "website_chat" }))).toBe("via the API");
  });
  it("null when nothing is known", () => {
    expect(creationHow(null)).toBeNull();
    expect(creationHow({})).toBeNull();
  });
});

describe("creationDetailText", () => {
  it("joins how, source, channel and campaign; only what is known", () => {
    expect(creationDetailText({ how: "via the UK form", source: "Facebook", channel: "Paid", campaign: "UK Intake" }))
      .toBe("via the UK form · Source: Facebook · Channel: Paid · Campaign: UK Intake");
    expect(creationDetailText({ how: "manually" })).toBe("manually");
    expect(creationDetailText({ source: "Facebook" })).toBe("· Source: Facebook");
    expect(creationDetailText({ how: " ", source: "", channel: null })).toBeNull();
    expect(creationDetailText(undefined)).toBeNull();
  });
});

describe("ensureCreationEvent detail line", () => {
  const detail = { how: "via the UK form", source: "Facebook", channel: "Paid", campaign: "UK Intake" };
  it("a real creation row gets how + source + channel + campaign", () => {
    const audit = ev({ id: "l-1", kind: "created", actor_id: "u1", actor_name: "Binod", verb: "Lead created" });
    const out = ensureCreationEvent([audit], { ...OPTS, detail });
    expect(out.find((e) => e.kind === "created")?.object).toBe("via the UK form · Source: Facebook · Channel: Paid · Campaign: UK Intake");
  });
  it("no person: it reads 'Lead created', and the source is always in the detail, never in a person's slot", () => {
    const out = ensureCreationEvent([], { ...OPTS, detail: { source: "Facebook form", channel: "Paid" } });
    expect(out[0]).toMatchObject({ source: "Lead", verb: "created", object: "· Source: Facebook form · Channel: Paid" });
  });
  it("a form submission with no person: 'Lead created via the UK form · Source: …', no 'Added by' (the form says how)", () => {
    const audit = ev({ id: "l-2", kind: "created", actor_id: null, source: "Facebook form", verb: "Lead created" });
    const out = ensureCreationEvent([audit], { ...OPTS, detail });
    expect(out.find((e) => e.kind === "created")).toMatchObject({ source: "Lead", verb: "created", object: "via the UK form · Source: Facebook · Channel: Paid · Campaign: UK Intake" });
  });
  it("no detail and no person: 'Source: not recorded' (and no 'Added by' unless the history was really looked at)", () => {
    expect(ensureCreationEvent([], { createdAt: OPTS.createdAt, sourceLabel: null })[0].object).toBe("· Source: not recorded");
  });
  it("a person with no detail: nothing extra (as before)", () => {
    const audit = ev({ id: "l-1", kind: "created", actor_id: "u1", actor_name: "Binod", verb: "Lead created" });
    expect(ensureCreationEvent([audit], OPTS).find((e) => e.kind === "created")?.object).toBeNull();
  });
});

describe("ensureCreationEvent wording (EDGEX-282)", () => {
  const created = (o: Partial<PreviewActivity> = {}) => ev({ id: "c", kind: "created", verb: "Lead created", ...o });
  const line = (out: PreviewActivity[]) => { const e = out.find((x) => x.kind === "created")!; return `${e.actor_name ?? e.source} ${e.verb}${e.object ? ` ${e.object}` : ""}`; };

  it("a person is recorded: 'Kamana created the lead manually · Source: Referral' (as today)", () => {
    const out = ensureCreationEvent([created({ actor_id: "u1", actor_name: "Kamana" })], { ...OPTS, detail: { how: "manually", source: "Referral" } });
    expect(line(out)).toBe("Kamana created the lead manually · Source: Referral");
  });
  it("no person, nothing says how, history really looked at: 'Lead created · Source: Referral · Added by: not recorded'", () => {
    const out = ensureCreationEvent([], { ...OPTS, historyComplete: true, detail: { source: "Referral" } });
    expect(line(out)).toBe("Lead created · Source: Referral · Added by: not recorded");
    expect(line(out)).not.toContain("Referral created");
  });
  it("a creation row without a person was seen: 'Added by: not recorded' is true even if the history was cut off", () => {
    const out = ensureCreationEvent([created()], { ...OPTS, historyComplete: false, detail: { source: "Referral" } });
    expect(line(out)).toBe("Lead created · Source: Referral · Added by: not recorded");
  });
  it("history cut off and no creation row seen: no 'Added by' (we did not really look)", () => {
    const out = ensureCreationEvent([], { ...OPTS, historyComplete: false, detail: { source: "Referral" } });
    expect(line(out)).toBe("Lead created · Source: Referral");
  });
  it("no person, how is known: 'Lead created via the UK Intake form · Source: …', no 'Added by'", () => {
    const out = ensureCreationEvent([created()], { ...OPTS, historyComplete: true, detail: { how: "via the UK Intake form", source: "UK Intake" } });
    expect(line(out)).toBe("Lead created via the UK Intake form · Source: UK Intake");
  });
  it("no person, no source: 'Lead created · Source: not recorded · Added by: not recorded'", () => {
    const out = ensureCreationEvent([], { createdAt: OPTS.createdAt, sourceLabel: null, historyComplete: true, detail: {} });
    expect(line(out)).toBe("Lead created · Source: not recorded · Added by: not recorded");
  });
  it("check-in referral with a name: Source, Referred by, Channel; no 'Campaign: Ram Sharma'", () => {
    const { referredBy, campaign } = splitReferrer({ medium: "check_in", source: "referral" }, "Ram Sharma");
    const out = ensureCreationEvent([], { ...OPTS, historyComplete: true, detail: { source: "Referral", referredBy, channel: "Check in", campaign } });
    expect(line(out)).toBe("Lead created · Source: Referral · Referred by: Ram Sharma · Channel: Check in · Added by: not recorded");
    expect(line(out)).not.toContain("Campaign");
  });
  it("still exactly one creation entry, and a row with a person wins over one without", () => {
    const out = ensureCreationEvent([created({ id: "s" }), created({ id: "p", actor_id: "u2", actor_name: "Gita" })], OPTS);
    expect(out.filter((e) => e.kind === "created").map((e) => e.id)).toEqual(["p"]);
  });
});

describe("splitReferrer", () => {
  it("only a check-in referral turns the campaign into 'Referred by'", () => {
    expect(splitReferrer({ medium: "check_in", source: "referral" }, " Ram Sharma ")).toEqual({ referredBy: "Ram Sharma", campaign: null });
    expect(splitReferrer({ medium: "paid", source: "referral" }, "Spring promo")).toEqual({ referredBy: null, campaign: "Spring promo" });
    expect(splitReferrer({ medium: "check_in", source: "walk_in" }, "Ram Sharma")).toEqual({ referredBy: null, campaign: "Ram Sharma" });
    expect(splitReferrer({ medium: "check_in", source: "referral" }, null)).toEqual({ referredBy: null, campaign: null });
  });
});

describe("affiliate on the creation line", () => {
  it("affiliateLabel: name and code, or the bare code when the register has no name, or nothing", () => {
    expect(affiliateLabel("Ram Traders", "RAM01")).toBe("Ram Traders (RAM01)");
    expect(affiliateLabel("  Ram Traders ", " RAM01 ")).toBe("Ram Traders (RAM01)");
    expect(affiliateLabel(null, "RAM01")).toBe("RAM01");
    expect(affiliateLabel("", "RAM01")).toBe("RAM01");
    expect(affiliateLabel("Ram Traders", null)).toBeNull();
    expect(affiliateLabel("Ram Traders", "  ")).toBeNull();
    expect(affiliateLabel(undefined, undefined)).toBeNull();
  });

  it("is said after the source and before channel and campaign", () => {
    expect(creationDetailText({ how: "via the Registration Form form", source: "Registration Form", affiliate: "Ram Traders (RAM01)", channel: "Paid", campaign: "UK" }))
      .toBe("via the Registration Form form · Source: Registration Form · Affiliate: Ram Traders (RAM01) · Channel: Paid · Campaign: UK");
  });

  it("is said with the source, and alone it still shows", () => {
    expect(creationDetailText({ how: "via a form", source: "Facebook", affiliate: "RAM01" })).toBe("via a form · Source: Facebook · Affiliate: RAM01");
    expect(creationDetailText({ affiliate: "RAM01" })).toBe("· Affiliate: RAM01");
  });

  it("a lead with no affiliate gets exactly the line it had before", () => {
    expect(creationDetailText({ how: "via the UK form", source: "Facebook", affiliate: null })).toBe("via the UK form · Source: Facebook");
    expect(creationDetailText({ how: "manually", affiliate: " " })).toBe("manually");
  });

  it("ensureCreationEvent carries it onto the creation row", () => {
    const out = ensureCreationEvent([], { ...OPTS, detail: { affiliate: "Ram Traders (RAM01)" } });
    expect(out[0].object).toBe("· Source: not recorded · Affiliate: Ram Traders (RAM01)");
  });
});

describe("heard from on the creation line", () => {
  it("heardFromLabel: 'X: Y' becomes 'X (Y)', a bare X stays, blank is nothing, only the first ': ' splits", () => {
    expect(heardFromLabel("Student referral: Ram Sharma")).toBe("Student referral (Ram Sharma)");
    expect(heardFromLabel("Social media: Instagram")).toBe("Social media (Instagram)");
    expect(heardFromLabel("Seminar / Event")).toBe("Seminar / Event");
    expect(heardFromLabel("  Direct / Google  ")).toBe("Direct / Google");
    expect(heardFromLabel("")).toBeNull();
    expect(heardFromLabel("   ")).toBeNull();
    expect(heardFromLabel(null)).toBeNull();
    expect(heardFromLabel(undefined)).toBeNull();
    expect(heardFromLabel("Student referral: Ram: Sharma")).toBe("Student referral (Ram: Sharma)");
    expect(heardFromLabel("Student referral:")).toBe("Student referral:");
  });

  it("order: via form · Source · Heard from · Affiliate · Channel · Campaign", () => {
    expect(creationDetailText({ how: "via the Registration Form form", source: "Registration Form", heardFrom: "Social media (Instagram)", affiliate: "Ram Traders (RAM01)", channel: "Paid", campaign: "UK" }))
      .toBe("via the Registration Form form · Source: Registration Form · Heard from: Social media (Instagram) · Affiliate: Ram Traders (RAM01) · Channel: Paid · Campaign: UK");
  });

  it("is said with the source, and alone it still shows", () => {
    expect(creationDetailText({ how: "via a form", source: "Facebook", heardFrom: "Seminar / Event" })).toBe("via a form · Source: Facebook · Heard from: Seminar / Event");
    expect(creationDetailText({ heardFrom: "Seminar / Event" })).toBe("· Heard from: Seminar / Event");
  });

  it("a lead with no heard-from gets exactly the line it had before", () => {
    expect(creationDetailText({ how: "via the UK form", source: "Facebook", affiliate: "RAM01", heardFrom: null })).toBe("via the UK form · Source: Facebook · Affiliate: RAM01");
    expect(creationDetailText({ how: "manually", heardFrom: " " })).toBe("manually");
  });
});

describe("creationHow: a form already named '… Form'", () => {
  const via = (name: string) => creationHow({ form_name: { old: null, new: name } });
  it("does not repeat the word", () => {
    expect(via("Test Prep Form")).toBe("via the Test Prep Form");
    expect(via("Inquiry FORM")).toBe("via the Inquiry FORM");
    expect(via("Contact")).toBe("via the Contact form");
    expect(via("Platform")).toBe("via the Platform form");
  });
});

describe("pickCreationRow (merged leads have two creation rows)", () => {
  const pick = (...rows: [string, string | null][]) => pickCreationRow(rows, (r) => r[0], (r) => r[1])?.[0];
  it("is the oldest row with a person, else the oldest, whatever order the rows arrive in", () => {
    expect(pick(["2", "a"], ["1", "b"])).toBe("1");
    expect(pick(["1", null], ["2", "a"])).toBe("2");
    expect(pick(["2", null], ["1", null])).toBe("1");
    expect(pick()).toBeUndefined();
  });
});
