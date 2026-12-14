import { describe, it, expect } from "vitest";
import { SELECT_NONE, fromSelectValue, toSelectValue } from "./select-sentinel";

describe("select sentinel (\"\" <-> Radix-safe value)", () => {
  it("maps empty / null / undefined to the sentinel and back to null", () => {
    for (const v of ["", null, undefined]) expect(toSelectValue(v)).toBe(SELECT_NONE);
    expect(fromSelectValue(SELECT_NONE)).toBeNull();
  });
  it("leaves real values untouched", () => {
    expect(toSelectValue("layer-1")).toBe("layer-1");
    expect(fromSelectValue("layer-1")).toBe("layer-1");
  });
});
