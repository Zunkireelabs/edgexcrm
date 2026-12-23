import { describe, expect, it } from "vitest";
import { containsHiddenValue, maskEmail, maskPhone } from "./hidden-values";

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
