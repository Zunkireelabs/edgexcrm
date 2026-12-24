import { describe, expect, it } from "vitest";
import { containsHiddenValue, findContacts, maskAll, maskCut, maskEmail, maskKnown, maskPhone } from "./hidden-values";

describe("hidden values", () => {
  it("masks in the agreed formats", () => {
    expect(maskPhone("+977 9741234276")).toBe("+977 97•• ••• 276");
    expect(maskPhone("9741234276")).toBe("97•• ••• 276");
    expect(maskPhone("12345")).toBe("[hidden number]");
    expect(maskEmail("sarita@gmail.com")).toBe("sa•••@gmail.com");
    expect(maskEmail("ab@gmail.com")).toBe("[hidden email]");
  });
  it.each(["+977 97•• ••• 276", "call 97•• ••• 276 now", "sa•••@gmail.com", "[hidden number]", "[hidden email]"])("recognises %s", (t) => {
    expect(containsHiddenValue(t)).toBe(true);
  });
  it.each(["• 25 students", "•• note", "••• break", "9741234276", "sarita@gmail.com", "", null, undefined])("leaves %s alone", (t) => {
    expect(containsHiddenValue(t)).toBe(false);
  });
});

describe("finding contact details in text", () => {
  it.each([
    ["call 9741234276 now", "call 97•• ••• 276 now"],
    ["+977-974 123 4276", "+977 97•• ••• 276"],
    ["९७४१२३४२७६", "97•• ••• 276"],
    ["call9741234276 and 9741234276_cv.pdf", "call97•• ••• 276 and 97•• ••• 276_cv.pdf"],
    ["9700000111 9700000222", "[hidden number]"],
    ["mail sarita@gmail.com.", "mail sa•••@gmail.com."],
    ["2026-13-45", "20•• ••• 345"],
    ["20261223", "20•• ••• 223"],
    ["2026-12-23 9741234276", "[hidden number]"],
    ["9741234276 10:30", "97•• ••• 276 10:30"],
  ])("maskAll %s", (from, to) => {
    expect(maskAll(from)).toBe(to);
    expect(maskAll(to)).toBe(to);
    expect(containsHiddenValue(to)).toBe(true);
  });
  it.each([
    "2026-12-23", "23-12-2026", "23.12.2026", "2083-09-32", "2024-2025", "2026-12-23 2026-12-25", "(2026-12-23 14:30)",
    "IELTS 7.5, fee 25,00,000, 23/12/2026, grade 3.45, year 2083",
  ])("maskAll leaves %s", (t) => {
    expect(maskAll(t)).toBe(t);
  });
  it("maskKnown hides only the student's own values, however they are written", () => {
    const known = ["+977 974-1234276", "Sarita@Gmail.com"];
    expect(maskKnown("You: ९७४१२३४२७६, sarita@gmail.com. Office: 01-5970000 / 9801111111, info@school.edu", known)).toBe(
      "You: 97•• ••• 276, sa•••@gmail.com. Office: 01-5970000 / 9801111111, info@school.edu",
    );
    // A known number typed in Nepali digits, and two numbers in one run.
    expect(maskKnown("9741234276", ["९७४१२३४२७६"])).toBe("97•• ••• 276");
    expect(maskKnown("9801111111 9741234276", known)).toBe("[hidden number]");
  });
  it.each([
    ["+971501234567", "050 123 4567"],
    ["+61412345678", "0412 345 678"],
    ["+977 1 5970000", "01-5970000"],
  ])("maskKnown finds %s written without its country code", (known, written) => {
    expect(maskKnown(`call ${written}`, [known])).not.toContain(written);
  });
  it("findContacts splits numbers that were typed together", () => {
    const found = findContacts("mine 9700000111 9700000222 or a@school.edu, born 2004-05-06");
    expect(maskKnown("9700000111 then 9700000222 then a@school.edu", found)).not.toMatch(/0000|a@school/);
    expect(findContacts("2004-05-06")).toEqual([]);
    expect(maskKnown("on 984 1234567", findContacts("984 123 4567 25 times"))).not.toContain("1234567");
  });
  it.each(["9741234276", "sarita@gmail.com"])("maskCut shows nothing of %s split at the limit", (value) => {
    const cut = `${"x ".repeat(96)}${value}`.slice(0, 200);
    expect(maskCut(cut, 200)).toBe(`${"x ".repeat(95)}x…`);
  });
});
