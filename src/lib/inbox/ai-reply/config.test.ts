import { describe, it, expect } from "vitest";
import { aiReplyRichEnabled, richSearchTimeoutMs, SEARCH_RICH_TIMEOUT_MS, aiReplyEnv, aiReplyServerEnabled, parseAiReplyInput, readAiReplyConfig, readNeedsHuman } from "./config";

describe("readAiReplyConfig", () => {
  it("is off for a channel with nothing stored, or odd values", () => {
    expect(readAiReplyConfig(null)).toEqual({ enabled: false, siteId: "" });
    expect(readAiReplyConfig({})).toEqual({ enabled: false, siteId: "" });
    expect(readAiReplyConfig({ website_chat_ai: { enabled: "yes", siteId: 5 } })).toEqual({ enabled: false, siteId: "" });
  });
  it("is only on when it is switched on AND has a site id", () => {
    expect(readAiReplyConfig({ website_chat_ai: { enabled: true, siteId: "admizz-edu" } })).toEqual({ enabled: true, siteId: "admizz-edu" });
    expect(readAiReplyConfig({ website_chat_ai: { enabled: true, siteId: "  " } }).enabled).toBe(false);
  });
  it("does not read the widget settings key", () => {
    expect(readAiReplyConfig({ website_chat: { enabled: true, siteId: "x" } }).enabled).toBe(false);
  });
});

describe("parseAiReplyInput", () => {
  it("accepts on with a site id, and off without one", () => {
    expect(parseAiReplyInput({ enabled: true, siteId: " admizz-edu " })).toEqual({ ok: true, value: { enabled: true, siteId: "admizz-edu" } });
    expect(parseAiReplyInput({ enabled: false, siteId: "" })).toEqual({ ok: true, value: { enabled: false, siteId: "" } });
  });
  it("refuses turning it on without a site id", () => {
    const r = parseAiReplyInput({ enabled: true, siteId: "" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.siteId).toBeDefined();
  });
  it("refuses a bad site id, a non-boolean switch and a non-object body", () => {
    expect(parseAiReplyInput({ enabled: false, siteId: "bad id!" }).ok).toBe(false);
    expect(parseAiReplyInput({ enabled: "true", siteId: "a" }).ok).toBe(false);
    expect(parseAiReplyInput(null).ok).toBe(false);
    expect(parseAiReplyInput([]).ok).toBe(false);
  });
});

describe("aiReplyEnv", () => {
  const ok = { INBOX_AI_REPLY_ENABLED: "true", ZUNKIREE_SEARCH_URL: "https://api.example.com/", ZUNKIREE_SEARCH_KEY: "k" };
  it("needs the flag, the address and the key", () => {
    expect(aiReplyEnv(ok)).toEqual({ url: "https://api.example.com", key: "k" });
    expect(aiReplyEnv({ ...ok, INBOX_AI_REPLY_ENABLED: "false" })).toBeNull();
    expect(aiReplyEnv({ ...ok, ZUNKIREE_SEARCH_URL: "" })).toBeNull();
    expect(aiReplyEnv({ ...ok, ZUNKIREE_SEARCH_KEY: undefined })).toBeNull();
    expect(aiReplyServerEnabled({})).toBe(false);
  });
});

describe("readNeedsHuman", () => {
  it("reads the flag the AI leaves on a chat", () => {
    expect(readNeedsHuman({ needs_human: { at: "2026-11-25T10:00:00Z", reason: "asked_for_person" } })).toEqual({ at: "2026-11-25T10:00:00Z", reason: "asked_for_person" });
    expect(readNeedsHuman({})).toBeNull();
    expect(readNeedsHuman(null)).toBeNull();
    expect(readNeedsHuman({ needs_human: { reason: "x" } })).toBeNull();
  });
});

describe("rich answers settings", () => {
  it("rich is off unless INBOX_AI_REPLY_RICH is exactly true", () => {
    expect(aiReplyRichEnabled({})).toBe(false);
    expect(aiReplyRichEnabled({ INBOX_AI_REPLY_RICH: "false" })).toBe(false);
    expect(aiReplyRichEnabled({ INBOX_AI_REPLY_RICH: "1" })).toBe(false);
    expect(aiReplyRichEnabled({ INBOX_AI_REPLY_RICH: "true" })).toBe(true);
  });
  it("the rich time limit comes from SEARCH_RICH_TIMEOUT_MS when sensible, else the default", () => {
    expect(SEARCH_RICH_TIMEOUT_MS).toBe(12_000);
    expect(richSearchTimeoutMs({})).toBe(SEARCH_RICH_TIMEOUT_MS);
    expect(richSearchTimeoutMs({ SEARCH_RICH_TIMEOUT_MS: "8000" })).toBe(8000);
    for (const bad of ["abc", "", "0", "500", "999999", "-5", "7.5"]) expect(richSearchTimeoutMs({ SEARCH_RICH_TIMEOUT_MS: bad })).toBe(SEARCH_RICH_TIMEOUT_MS);
  });
});

describe("parseAiReplyInput: office hours", () => {
  const hours = { timezone: "Asia/Kathmandu", days: [0, 1, 2, 3, 4, 5], open: "10:00", close: "18:00" };
  it("accepts valid office hours and passes them through", () => {
    expect(parseAiReplyInput({ enabled: true, siteId: "admizz-edu", officeHours: hours })).toEqual({ ok: true, value: { enabled: true, siteId: "admizz-edu", officeHours: hours } });
  });
  it("office hours are optional: a save without them has none to write (the route keeps what is saved)", () => {
    expect(parseAiReplyInput({ enabled: false, siteId: "" })).toEqual({ ok: true, value: { enabled: false, siteId: "" } });
  });
  it("rejects bad office hours with a message under officeHours", () => {
    const r = parseAiReplyInput({ enabled: false, siteId: "", officeHours: { ...hours, close: "09:00" } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.officeHours).toEqual(["Closing time must be after the opening time"]);
    const bad = parseAiReplyInput({ enabled: false, siteId: "", officeHours: { ...hours, days: [], timezone: "Nowhere/Land" } });
    expect(bad.ok).toBe(false);
  });
});
