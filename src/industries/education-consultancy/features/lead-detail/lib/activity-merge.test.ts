import { describe, it, expect } from "vitest";
import type { LeadActivity } from "@/lib/supabase/queries";
import { parseApplicationFeed } from "./application-feed";
import { chipCounts, dayLabel, filterFeed, groupByDay, mergeFeed, type FeedInputs } from "./activity-merge";

// Local-time constructors so the tests hold in any timezone.
const at = (m: number, d: number, h = 12, min = 0) => new Date(2026, m - 1, d, h, min).toISOString();
const NOW = new Date(2026, 10, 12, 18, 0); // 12 Nov 2026, local

const names: Record<string, string> = { u1: "Farhan Ali", u2: "Gita Karki" };
const nameOf = (id: string | null | undefined, fb?: string | null) => (id ? names[id] ?? fb ?? null : fb ?? null);

function audit(over: Partial<LeadActivity> & { id: string; created_at: string }): LeadActivity {
  return { action: "update", entity_type: "lead", changes: {}, user_id: "u2", ...over } as LeadActivity;
}

const base: FeedInputs = {
  notes: [], logged: [], emails: [], audits: [], leadCreatedAt: at(10, 19), sourceLabel: "Website form", nameOf,
};

describe("mergeFeed", () => {
  it("ALWAYS has the creation event, even for a lead with no audit rows", () => {
    const feed = mergeFeed(base);
    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({ kind: "created", verb: "created", source: "Lead", object: "· Source: Website form", at: base.leadCreatedAt });
  });

  it("never has two creation events: an audit creation row wins over the synthetic one", () => {
    const feed = mergeFeed({ ...base, audits: [audit({ id: "a1", action: "created", created_at: at(10, 19, 9) })] });
    expect(feed.filter((f) => f.kind === "created")).toHaveLength(1);
    expect(feed.find((f) => f.kind === "created")?.actor_name).toBe("Gita Karki");
  });

  it("the creation entry says how the lead came in and where from (form name, source, channel, campaign)", () => {
    const feed = mergeFeed({
      ...base, intakeChannel: "Paid", intakeCampaign: "UK Intake",
      audits: [audit({ id: "a1", action: "lead.submission", user_id: null as unknown as string, created_at: at(10, 19, 9),
        changes: { is_first: { old: null, new: true }, form_name: { old: null, new: "UK Intake" }, created_via: { old: null, new: "public_form" } } })],
    });
    expect(feed.find((f) => f.kind === "created")).toMatchObject({
      source: "Lead", verb: "created", object: "via the UK Intake form · Source: Website form · Channel: Paid · Campaign: UK Intake",
    });
  });

  describe("leads made from a chat (EDGEX-315)", () => {
    const made = (id: string, source: string | null, day: number, userId: string | null = "u1") => audit({
      id, action: "lead.created", user_id: userId as string, created_at: at(10, day),
      changes: source ? { source: { old: null, new: source } } : { created_via: { old: null, new: "manual" } },
    });
    const lines = (audits: ReturnType<typeof made>[], sourceLabel: string | null = null) =>
      mergeFeed({ ...base, sourceLabel, auditsComplete: true, audits, nameOf: (id) => (id === "u1" ? "Gita Karki" : id === "u2" ? "Ram Rai" : null) })
        .filter((f) => f.kind === "created").map((f) => `${f.actor_name ?? f.source} ${f.verb} ${f.object ?? ""}`.trim());

    it("reads as the client asked: staff WhatsApp, staff website chat, and the chat on its own", () => {
      expect(lines([made("c", "whatsapp_chat", 19)])).toEqual(["Gita Karki created the lead from WhatsApp message"]);
      expect(lines([made("c", "website_chat", 19)], "Website")).toEqual(["Gita Karki created the lead from website chat · Source: Website"]);
      expect(lines([made("c", "website_chat", 19, null)], "Website")).toEqual(["Lead created from website chat · Source: Website"]);
    });

    it.each([
      ["typed first, WhatsApp by another person later", [18, "u1"], [19, "u2"], "Gita Karki created the lead manually"],
      ["WhatsApp by another person first, typed later", [19, "u1"], [18, "u2"], "Ram Rai created the lead from WhatsApp message"],
      ["typed first, WhatsApp by nobody later", [18, "u1"], [19, null], "Gita Karki created the lead manually"],
      ["WhatsApp by nobody first, typed later", [19, "u1"], [18, null], "Gita Karki created the lead manually"],
    ] as const)("merged lead, %s: one line, person and 'how' from the same row", (_name, typed, chat, expected) => {
      const rows = [made("m", null, typed[0], typed[1]), made("w", "whatsapp_chat", chat[0], chat[1])];
      expect(lines(rows)).toEqual([expected]);
      expect(lines([...rows].reverse())).toEqual([expected]);
    });
  });

  describe("who added the lead (EDGEX-282)", () => {
    const line = (feed: ReturnType<typeof mergeFeed>) => { const e = feed.find((f) => f.kind === "created")!; return `${e.actor_name ?? e.source} ${e.verb} ${e.object ?? ""}`.trim(); };
    const referral = { ...base, sourceLabel: "Referral" };
    const filler = (n: number) => Array.from({ length: n }, (_, k) => audit({ id: `u${k}`, created_at: at(11, 1, 1, k), changes: { stage_id: { old: "a", new: "b" } } }));

    it("nobody recorded and the whole history loaded: 'Lead created · Source: Referral · Added by: not recorded'", () => {
      const out = mergeFeed({ ...referral, auditsComplete: true });
      expect(line(out)).toBe("Lead created · Source: Referral · Added by: not recorded");
      expect(line(out)).not.toContain("Referral created");
    });
    it("50 loaded rows and no creation row: the creation row may just not be loaded, so no 'Added by'", () => {
      const out = mergeFeed({ ...referral, audits: filler(50), auditsComplete: false });
      expect(line(out)).toBe("Lead created · Source: Referral");
      expect(out.filter((f) => f.kind === "created")).toHaveLength(1);
    });
    it("a person-less creation row that was seen says 'not recorded' even when the history is long", () => {
      const out = mergeFeed({ ...referral, audits: [audit({ id: "c", action: "created", user_id: null as unknown as string, created_at: at(10, 19, 9) })], auditsComplete: false });
      expect(line(out)).toBe("Lead created · Source: Referral · Added by: not recorded");
    });
    it("a person is recorded: 'Gita Karki created the lead' as today", () => {
      const out = mergeFeed({ ...referral, audits: [audit({ id: "c", action: "created", created_at: at(10, 19, 9), changes: { created_via: { old: null, new: "manual" } } })], auditsComplete: true });
      expect(line(out)).toBe("Gita Karki created the lead manually · Source: Referral");
    });
    it("check-in referral: 'Referred by' replaces 'Campaign'; any other referral keeps 'Campaign'", () => {
      const checkIn = mergeFeed({ ...referral, auditsComplete: true, intakeChannel: "Check in", intakeCampaign: "Ram Sharma", intakeMediumRaw: "check_in", intakeSourceRaw: "referral" });
      expect(line(checkIn)).toBe("Lead created · Source: Referral · Referred by: Ram Sharma · Channel: Check in · Added by: not recorded");
      const other = mergeFeed({ ...referral, auditsComplete: true, intakeChannel: "Paid", intakeCampaign: "Spring promo", intakeMediumRaw: "paid", intakeSourceRaw: "referral" });
      expect(line(other)).toBe("Lead created · Source: Referral · Channel: Paid · Campaign: Spring promo · Added by: not recorded");
    });
  });

  it("the creation entry names the affiliate the lead came through, after the source", () => {
    const feed = mergeFeed({
      ...base, affiliate: "Ram Traders (RAM01)",
      audits: [audit({ id: "a1", action: "lead.submission", user_id: null as unknown as string, created_at: at(10, 19, 9),
        changes: { is_first: { old: null, new: true }, form_name: { old: null, new: "Registration Form" }, created_via: { old: null, new: "public_form" } } })],
    });
    expect(feed.find((f) => f.kind === "created")?.object).toBe("via the Registration Form · Source: Website form · Affiliate: Ram Traders (RAM01)");
  });

  it("the creation entry says how the lead heard of us, after the source and before the affiliate", () => {
    const feed = mergeFeed({
      ...base, heardFrom: "Student referral (Ram Sharma)", affiliate: "Ram Traders (RAM01)",
      audits: [audit({ id: "a1", action: "lead.submission", user_id: null as unknown as string, created_at: at(10, 19, 9),
        changes: { is_first: { old: null, new: true }, form_name: { old: null, new: "Registration Form" }, created_via: { old: null, new: "public_form" } } })],
    });
    expect(feed.find((f) => f.kind === "created")?.object).toBe("via the Registration Form · Source: Website form · Heard from: Student referral (Ram Sharma) · Affiliate: Ram Traders (RAM01)");
  });

  it("no affiliate: the creation entry is unchanged", () => {
    const feed = mergeFeed({
      ...base, affiliate: null,
      audits: [audit({ id: "a1", action: "lead.submission", user_id: null as unknown as string, created_at: at(10, 19, 9),
        changes: { is_first: { old: null, new: true }, form_name: { old: null, new: "Registration Form" }, created_via: { old: null, new: "public_form" } } })],
    });
    expect(feed.find((f) => f.kind === "created")?.object).toBe("via the Registration Form · Source: Website form");
  });

  it("a lead added by hand says so", () => {
    const feed = mergeFeed({
      ...base,
      audits: [audit({ id: "a1", action: "lead.submission", created_at: at(10, 19, 9),
        changes: { is_first: { old: null, new: true }, created_via: { old: null, new: "manual" } } })],
    });
    expect(feed.find((f) => f.kind === "created")?.object).toBe("manually · Source: Website form");
  });

  it("merges notes, calls, meetings, emails, stage moves, assignments and check-ins newest first", () => {
    const feed = mergeFeed({
      ...base,
      notes: [
        { id: "n1", user_id: "u1", user_email: "f@x", content: "<p>Prefers Sydney</p>", created_at: at(11, 9) },
        { id: "n2", user_id: "u2", user_email: "g@x", content: "[CHECK-IN] Visited on 6 Nov at 14:55 — Walk-in visit", created_at: at(11, 6) },
      ],
      logged: [
        { id: "l1", user_id: "u1", activity_type: "call", subject: null, description: "Interested", call_outcome: "connected", duration_minutes: 5, email_subject: null, email_body: null, created_at: at(11, 10) },
        { id: "l2", user_id: "u1", activity_type: "meeting", subject: "Campus visit", description: null, call_outcome: null, duration_minutes: null, email_subject: null, email_body: null, created_at: at(11, 8) },
        { id: "l3", user_id: "u1", activity_type: "email", subject: null, description: null, call_outcome: null, duration_minutes: null, email_subject: "Fees", email_body: null, created_at: at(11, 7) },
      ],
      emails: [{ id: "e1", direction: "outbound", from_email: "f@x", from_name: "Farhan", subject: "Next steps", sent_at: at(11, 4), received_at: null, sender_user_id: "u1" }],
      audits: [
        audit({ id: "a1", created_at: at(11, 5), changes: { stage_id: { old: "a", new: "Prospects" } } }),
        audit({ id: "a2", created_at: at(11, 3), changes: { assigned_to: { old: null, new: "u1" } } }),
        audit({ id: "a3", action: "lead.note_added", entity_type: "note", created_at: at(11, 9) }), // replaced by the real note
      ],
    });
    expect(feed.map((f) => f.id)).toEqual(["act-l1", "note-n1", "act-l2", "act-l3", "note-n2", "audit-a1", "email-e1", "audit-a2", "created-synthetic"]);
    expect(feed.find((f) => f.id === "audit-a3")).toBeUndefined();
    expect(feed.find((f) => f.id === "note-n1")).toMatchObject({ kind: "note", snippet: "Prefers Sydney", actor_name: "Farhan Ali" });
    expect(feed.find((f) => f.id === "note-n2")).toMatchObject({ kind: "checkin", verb: "checked in · Walk-in visit" });
    expect(feed.find((f) => f.id === "act-l1")?.verb).toBe("logged a call · Connected · 5m");
    expect(feed.find((f) => f.id === "audit-a2")).toMatchObject({ kind: "assigned", object: "Farhan Ali" });
  });

  it("counts per chip, and the All count is every item (this is the Activity tab's count)", () => {
    const feed = mergeFeed({
      ...base,
      notes: [
        { id: "n1", user_id: "u1", user_email: "f@x", content: "A note", created_at: at(11, 9) },
        { id: "n2", user_id: "u2", user_email: "g@x", content: "[CHECK-IN] Visited on 6 Nov at 14:55", created_at: at(11, 6) },
      ],
      logged: [{ id: "l1", user_id: "u1", activity_type: "call", subject: null, description: null, call_outcome: null, duration_minutes: null, email_subject: null, email_body: null, created_at: at(11, 10) }],
      emails: [{ id: "e1", direction: "inbound", from_email: "s@x", from_name: "Sita", subject: "Hi", sent_at: null, received_at: at(11, 4), sender_user_id: null }],
      audits: [
        audit({ id: "a1", created_at: at(11, 5), changes: { stage_id: { old: "a", new: "Prospects" } } }),
        audit({ id: "a2", created_at: at(11, 3), action: "consent.signed" }),
      ],
    });
    expect(chipCounts(feed)).toEqual({ all: feed.length, calls: 1, notes: 1, emails: 1, stage: 1, checkins: 1 });
    expect(feed).toHaveLength(7); // note, check-in, call, email, stage, consent, created
    expect(filterFeed(feed, "all")).toHaveLength(7);
    expect(filterFeed(feed, "checkins").map((f) => f.id)).toEqual(["note-n2"]);
    expect(filterFeed(feed, "calls").map((f) => f.id)).toEqual(["act-l1"]);
  });

  it("skips an email with no timestamp instead of crashing", () => {
    const feed = mergeFeed({ ...base, emails: [{ id: "e1", direction: "outbound", from_email: "f@x", from_name: null, subject: "x", sent_at: null, received_at: null, sender_user_id: null }] });
    expect(feed).toHaveLength(1);
  });
});

describe("no raw action key reaches a row", () => {
  it("lead.updated with tags reads 'Updated tags'; an unknown action reads 'Updated the lead'", () => {
    const feed = mergeFeed({
      ...base,
      audits: [
        audit({ id: "a1", action: "lead.updated", created_at: at(11, 5), changes: { tags: { old: [], new: ["x"] } } }),
        audit({ id: "a2", action: "lead.frobnicated", created_at: at(11, 4), changes: { zzz: { old: 1, new: 2 } } }),
        audit({ id: "a3", action: "lead.updated", created_at: at(11, 3), changes: {} }),
      ],
    });
    const lines = feed.filter((f) => f.id.startsWith("audit-")).map((f) => `${f.verb} ${f.object ?? ""}`.trim());
    expect(lines).toEqual(["Updated tags", "Updated the lead", "Updated the lead"]);
    for (const f of feed) expect(`${f.verb} ${f.object ?? ""}`).not.toMatch(/\b[a-z]+\.[a-z_]+\b/);
  });
});

describe("application notes and files (under All only)", () => {
  it("are merged into the timeline, count in All, and belong to no chip", () => {
    const feed = mergeFeed({
      ...base,
      appNotes: [
        { id: "appnote-a1", at: at(11, 9), authorId: "u1", content: "Offer received", where: "UEL · BA Hons", fileCount: 0 },
        { id: "appnote-entry-e1", at: at(11, 8), authorId: "u1", content: null, where: "UEL · BA Hons", fileCount: 2 },
      ],
      appDocs: [{ id: "appdoc-d1", at: at(11, 7), authorId: "u2", line: "Offer Letter · Offer", where: "UEL" }],
    });
    expect(feed.map((f) => f.id)).toEqual(["appnote-a1", "appnote-entry-e1", "appdoc-d1", "created-synthetic"]);
    expect(feed[0]).toMatchObject({ kind: "appnote", verb: "added an application note", object: "on UEL · BA Hons", snippet: "Offer received" });
    expect(feed[1].verb).toBe("added an application note · 2 files");
    expect(feed[1].snippet).toBeNull();
    expect(feed[2]).toMatchObject({ kind: "appdoc", verb: "added a document", object: "on UEL" });
    expect(chipCounts(feed)).toEqual({ all: 4, calls: 0, notes: 0, emails: 0, stage: 0, checkins: 0 });
  });

  it("parseApplicationFeed uses today's helpers: auto 'Attached:' text dropped, note-attached files not repeated as documents", () => {
    const { notes, docs } = parseApplicationFeed([{
      id: "A1", notes: "  Typed note ", created_at: at(11, 1), created_by: "u1", notes_updated_by: null, notes_updated_at: at(11, 2),
      university_name: "UEL", program_name: "BA Hons",
      application_notes: [{ id: "n1", content: "Attached: offer.pdf", user_id: "u1", created_at: at(11, 3), documents: [{ id: "d1", name: null, document_type: "offer_letter", original_filename: "offer.pdf", application_note_id: "n1", created_at: at(11, 3) }] }],
      application_documents: [
        { id: "d1", name: null, document_type: "offer_letter", original_filename: "offer.pdf", application_note_id: "n1", created_at: at(11, 3) },
        { id: "d2", name: "Transcript", document_type: "transcript", original_filename: null, application_note_id: null, uploaded_by: "u2", created_at: at(11, 4) },
      ],
    }]);
    expect(notes.map((n) => [n.id, n.at === at(11, 2) || n.at === at(11, 3), n.content, n.fileCount, n.where])).toEqual([
      ["appnote-A1", true, "  Typed note ", 0, "UEL · BA Hons"],
      ["appnote-entry-n1", true, null, 1, "UEL · BA Hons"],
    ]);
    expect(docs.map((d) => d.id)).toEqual(["appdoc-d2"]);
  });
});

describe("files under application notes and documents (EDGEX-183)", () => {
  const feed = (over: Partial<FeedInputs>) => mergeFeed({ ...base, ...over });

  it("an application note carries its files; the '· N files' verb stays", () => {
    const f = feed({
      appNotes: [{ id: "appnote-entry-e1", at: at(11, 8), authorId: "u1", content: null, where: "UEL", fileCount: 2, documents: [{ id: "d1", label: "Offer · Offer Letter" }, { id: "d2", label: "Passport" }] }],
    });
    expect(f[0].verb).toBe("added an application note · 2 files");
    expect(f[0].files).toEqual([{ id: "d1", label: "Offer · Offer Letter" }, { id: "d2", label: "Passport" }]);
  });

  it("an application document carries its document id as a single file", () => {
    const f = feed({ appDocs: [{ id: "appdoc-d9", documentId: "d9", at: at(11, 7), authorId: "u2", line: "Transcript · Transcript", where: "UEL" }] });
    expect(f[0]).toMatchObject({ kind: "appdoc", snippet: "Transcript · Transcript", files: [{ id: "d9", label: "Transcript · Transcript" }] });
  });

  it("no documents -> output identical to before (no `files` key at all)", () => {
    const f = feed({
      appNotes: [
        { id: "a", at: at(11, 9), authorId: "u1", content: "Note", where: null, fileCount: 0 },
        { id: "b", at: at(11, 8), authorId: "u1", content: "x", where: null, fileCount: 3, documents: [] },
      ],
      appDocs: [{ id: "appdoc-d1", at: at(11, 7), authorId: "u2", line: "L", where: null }],
    });
    for (const item of f.slice(0, 3)) expect("files" in item).toBe(false);
    expect(f[1].verb).toBe("added an application note · 3 files"); // count survives even without rows
  });

  it("parseApplicationFeed threads the documents (and ids) through from the API shape", () => {
    const { notes, docs } = parseApplicationFeed([{
      id: "A1", notes: null, created_at: at(11, 1), created_by: "u1", notes_updated_by: null, notes_updated_at: null,
      university_name: "UEL", program_name: "BA",
      application_notes: [{ id: "n1", content: "see files", user_id: "u1", created_at: at(11, 3), documents: [
        { id: "d1", name: "Offer", document_type: "offer_letter", original_filename: "o.pdf", application_note_id: "n1", created_at: at(11, 3) },
        { id: "d3", name: null, document_type: "passport", original_filename: "p.jpg", application_note_id: "n1", created_at: at(11, 3) },
      ] }],
      application_documents: [{ id: "d2", name: "Transcript", document_type: "transcript", original_filename: null, application_note_id: null, uploaded_by: "u2", created_at: at(11, 4) }],
    }]);
    expect(notes[0].documents).toEqual([{ id: "d1", label: "Offer · Offer Letter" }, { id: "d3", label: "p.jpg · Passport" }]);
    expect(docs[0]).toMatchObject({ id: "appdoc-d2", documentId: "d2" });
  });

  it("a note with no application_notes documents key parses to an empty list", () => {
    const { notes } = parseApplicationFeed([{ id: "A", notes: null, created_at: at(11, 1), created_by: null, notes_updated_by: null, notes_updated_at: null, university_name: null, program_name: null, application_notes: [{ id: "n", content: "hi", user_id: null, created_at: at(11, 2) }] }]);
    expect(notes[0].documents).toEqual([]);
    expect(notes[0].fileCount).toBe(0);
  });
});

describe("grouping", () => {
  it("labels Today / Yesterday / dates, newest group first", () => {
    expect(dayLabel(at(11, 12, 10), NOW)).toBe("Today");
    expect(dayLabel(at(11, 11, 10), NOW)).toBe("Yesterday");
    expect(dayLabel(at(11, 6, 10), NOW)).toBe("Nov 6");
    expect(dayLabel(new Date(2025, 11, 30).toISOString(), NOW)).toBe("Dec 30, 2025");
    const feed = mergeFeed({
      ...base,
      notes: [
        { id: "n1", user_id: "u1", user_email: "", content: "now", created_at: at(11, 12, 10) },
        { id: "n2", user_id: "u1", user_email: "", content: "then", created_at: at(11, 6, 15) },
      ],
    });
    const groups = groupByDay(feed, NOW);
    expect(groups.map((g) => g.label)).toEqual(["Today", "Nov 6", "Oct 19"]);
  });
});
