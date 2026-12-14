import { describe, it, expect } from "vitest";
import { matchesSearch } from "./conversation-search";

const row = { contact_display_name: "Sita Gurung", contact_phone: "+977 9800000001", last_message_preview: "Study in the UK?" };

describe("matchesSearch", () => {
  it("empty or blank search matches everything", () => {
    expect(matchesSearch(row, "")).toBe(true);
    expect(matchesSearch(row, "   ")).toBe(true);
  });
  it("matches name, phone and preview, ignoring case", () => {
    expect(matchesSearch(row, "sita")).toBe(true);
    expect(matchesSearch(row, "9800000001")).toBe(true);
    expect(matchesSearch(row, "the uk")).toBe(true);
  });
  it("no match returns false, and missing fields are skipped", () => {
    expect(matchesSearch(row, "canada")).toBe(false);
    expect(matchesSearch({ contact_display_name: null }, "x")).toBe(false);
  });
});
