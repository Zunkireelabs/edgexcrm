import { describe, it, expect } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";
import { contactKeys, honorsOptOut, isSendBlocked, parseOptOutCommand, saveOptOutCommand, type OptOutCommand } from "./opt-out";

const PHONE = "9779800000001";
const BSUID = "NP.1763000000000000001";
const contact = { external_contact_id: PHONE, contact_phone: `+${PHONE}` };
const T = (n: number) => `2026-12-16T10:0${n}:00.000Z`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = any;
const save = (db: AnyDb, command: OptOutCommand, at: string, over: Record<string, unknown> = {}) =>
  saveOptOutCommand(db, { tenantId: "t1", provider: "whatsapp", contact, command, at, text: command, ...over });
const blocked = (db: AnyDb, kind: "automated" | "marketing", over: Record<string, unknown> = {}) =>
  isSendBlocked(db, { tenantId: "t1", provider: "whatsapp", contact, kind, ...over });

describe("parseOptOutCommand", () => {
  it.each(["STOP", "stop", " Stop. ", "STOP!!!", "stop 🙏", "Unsubscribe", "Stop promotions", "रोक्नुहोस्", "बन्द गर्नुहोस्।", "Banda garnuhos"])("%s is a STOP", (t) => {
    expect(parseOptOutCommand(t)).toBe("stop");
  });
  it.each(["START", "start!", "सुरु गर्नुहोस्", "suru garnuhos"])("%s is a START", (t) => expect(parseOptOutCommand(t)).toBe("start"));
  it.each(["I want to stop my IELTS class", "When does the class start?", "don't stop", "bus stop", "stopped", "बन्द छ?", "", "   ", "🙏", null, undefined])("%s is neither", (t) => {
    expect(parseOptOutCommand(t)).toBeNull();
  });
  it("reads a tapped button by its title or its value", () => {
    expect(parseOptOutCommand("No more offers", "No more offers", "STOP")).toBe("stop");
    expect(parseOptOutCommand("Course fees", "Course fees", "fees")).toBeNull();
  });
});

describe("contactKeys", () => {
  it("is phone digits once, plus the user id", () => {
    expect(contactKeys({ ...contact, bsuid: BSUID })).toEqual([PHONE, BSUID]);
    expect(contactKeys({ external_contact_id: BSUID, contact_phone: null })).toEqual([BSUID]);
  });
});

describe("STOP and START", () => {
  it("only WhatsApp follows them; the website chat does not", () => {
    expect(honorsOptOut("whatsapp")).toBe(true);
    expect(honorsOptOut("chatwoot")).toBe(false);
  });

  it("STOP blocks automatic messages and marketing, and keeps proof", async () => {
    const f = fakeSupabase();
    expect(await save(f.db, "stop", T(1))).toBe(true);
    expect(await blocked(f.db, "automated")).toBe(true);
    expect(await blocked(f.db, "marketing")).toBe(true);
    expect(f.tables.inbox_opt_outs[0]).toMatchObject({ contact_key: PHONE, last_command: "stop", last_command_at: T(1), last_command_text: "stop" });
  });

  it("START brings back automatic messages but NOT marketing", async () => {
    const f = fakeSupabase();
    await save(f.db, "stop", T(1));
    expect(await save(f.db, "start", T(2))).toBe(true);
    expect(await blocked(f.db, "automated")).toBe(false);
    expect(await blocked(f.db, "marketing")).toBe(true);
  });

  it("a repeat changes nothing, so it is confirmed once", async () => {
    const f = fakeSupabase();
    await save(f.db, "stop", T(1));
    expect(await save(f.db, "stop", T(1))).toBe(false);
    expect(await save(f.db, "stop", T(2))).toBe(false);
    expect(f.tables.inbox_opt_outs).toHaveLength(1);
  });

  it("START from someone who never stopped is an ordinary message", async () => {
    const f = fakeSupabase();
    expect(await save(f.db, "start", T(1))).toBe(false); // nothing changed, so nothing is confirmed
    expect(await blocked(f.db, "automated")).toBe(false);
    expect(await blocked(f.db, "marketing")).toBe(false);
  });

  it("...but it is remembered: an older STOP that arrives late doesn't win", async () => {
    const f = fakeSupabase();
    await save(f.db, "start", T(5));
    expect(await save(f.db, "stop", T(1))).toBe(false);
    expect(await blocked(f.db, "automated")).toBe(false);
    expect(await save(f.db, "stop", T(6))).toBe(true); // a newer one still does
    expect(await blocked(f.db, "marketing")).toBe(true);
  });

  it("an older START that arrives late never undoes a newer STOP, and the other way round", async () => {
    const f = fakeSupabase();
    await save(f.db, "stop", T(5));
    expect(await save(f.db, "start", T(3))).toBe(false);
    expect(await blocked(f.db, "automated")).toBe(true);
    await save(f.db, "start", T(7));
    expect(await save(f.db, "stop", T(6))).toBe(false);
    expect(await blocked(f.db, "automated")).toBe(false);
  });

  it("covers the same person under their phone and their user id", async () => {
    const f = fakeSupabase();
    await save(f.db, "stop", T(1), { contact: { ...contact, bsuid: BSUID } });
    expect(await blocked(f.db, "automated", { contact: { external_contact_id: BSUID } })).toBe(true);
    expect(await blocked(f.db, "automated", { contact })).toBe(true);
  });

  it("never crosses tenants or touches another person", async () => {
    const f = fakeSupabase();
    await save(f.db, "stop", T(1));
    expect(await blocked(f.db, "automated", { tenantId: "t2" })).toBe(false);
    expect(await blocked(f.db, "automated", { contact: { external_contact_id: "9779800000002" } })).toBe(false);
  });

  it("throws when it can't save or read, so nothing is dropped or sent by mistake", async () => {
    const down = fakeSupabase({}, { fail: () => "db down" });
    await expect(save(down.db, "stop", T(1))).rejects.toThrow("db down");
    await expect(blocked(down.db, "automated")).rejects.toThrow("db down");
  });
});
