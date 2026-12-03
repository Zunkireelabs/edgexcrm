// Every word a visitor can read on the website chat is American English. This guards the fixed texts (config constants, every automatic
// message inside and outside office hours) against British spellings creeping back in. The widget has the same guard in
// src/lib/chat-widget/chat-widget-client.test.ts.

import { describe, it, expect } from "vitest";
import * as config from "./config";
import { autoMessageText, type AutoMessageKind } from "./messages";
import { closedSentence } from "./office-hours";
import { INSIDE_HOURS, OUTSIDE_HOURS } from "./office-hours-fixture";

const BRITISH = ["counsellor", "colour", "enrol", "programme", "organise", "centre", "favourite", "behaviour", "recognise", "apologise", "licence", "cheque", "grey"];
const hasBritish = (text: string) => BRITISH.filter((w) => new RegExp(`\\b${w}(?![a-z])`, "i").test(text));

describe("American English in every visitor-facing text", () => {
  const constants = Object.entries(config).filter(([, v]) => typeof v === "string") as [string, string][];
  it("covers the real constants (so the guard cannot silently check nothing)", () => {
    expect(constants.map(([k]) => k)).toEqual(expect.arrayContaining(["AI_FAILED_MESSAGE", "HANDOFF_MESSAGE", "HOLDING_MESSAGE", "HANDOFF_WAIT_MESSAGE", "HANDOFF_BUSY_MESSAGE", "AI_RESUME_LINE", "ATTACHMENT_ACK_MESSAGE"]));
  });
  it.each(constants)("%s has no British spelling", (_name, text) => {
    expect(hasBritish(text)).toEqual([]);
  });
  const kinds: AutoMessageKind[] = ["handoff", "holding", "failure", "handoff_wait", "attachment", "busy"];
  it.each(kinds)("the %s message, inside and outside office hours, has no British spelling", (kind) => {
    for (const now of [INSIDE_HOURS, OUTSIDE_HOURS]) expect(hasBritish(autoMessageText(kind, {}, now))).toEqual([]);
  });
  it("the closed sentence has none either, with or without an opening day", () => {
    expect(hasBritish(closedSentence(OUTSIDE_HOURS))).toEqual([]);
    expect(hasBritish(closedSentence(OUTSIDE_HOURS, { timezone: "Asia/Kathmandu", days: [], open: "10:00", close: "18:00" }))).toEqual([]);
  });
  it("the guard really catches a British spelling", () => {
    expect(hasBritish("A counsellor will take the colour programme to the centre")).toEqual(["counsellor", "colour", "programme", "centre"]);
  });
  it("each automatic message is short: one or two sentences inside hours", () => {
    for (const kind of kinds) expect(autoMessageText(kind, {}, INSIDE_HOURS).length).toBeLessThanOrEqual(110);
  });
  it("outside hours the reply time is still said (the office-hours wording is kept)", () => {
    for (const kind of kinds) expect(autoMessageText(kind, {}, OUTSIDE_HOURS)).toMatch(/closed now/i);
    expect(autoMessageText("busy", {}, OUTSIDE_HOURS)).toContain("10:00 AM tomorrow (Nepal time)");
  });
  it("the busy message inside hours is the agreed wording", () => {
    expect(autoMessageText("busy", {}, INSIDE_HOURS)).toBe("All our counselors are busy right now. We'll call you back, so please keep your phone ready.");
  });
});
