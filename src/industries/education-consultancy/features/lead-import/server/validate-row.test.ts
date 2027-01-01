import { describe, expect, it } from "vitest";
import { checkRow } from "./validate-row";

describe("checkRow", () => {
  it("cleans the values and makes the comparison keys", () => {
    const r = checkRow({ first_name: " Asha ", last_name: "Test", email: "Asha@Example.com ", phone: "980-000 0001", junk: "x" });
    expect(r.problem).toBeNull();
    expect(r.mapped).toEqual({ first_name: "Asha", last_name: "Test", email: "asha@example.com", phone: "+977-9800000001" });
    expect(r).toMatchObject({ email_key: "asha@example.com", phone_key: "9800000001", name_key: "asha test" });
  });

  it("uses the row's country for a number without a code", () => {
    expect(checkRow({ first_name: "A", phone: "9800000001", country: "India" }).mapped.phone).toBe("+91-9800000001");
    expect(checkRow({ first_name: "A", phone: "9800000001", country: "Narnia" }).problem).toMatch("does not know this country");
    // A number with its own code does not need the country.
    expect(checkRow({ first_name: "A", phone: "+977 9800000001", country: "Narnia" }).problem).toBeNull();
    expect(checkRow({ first_name: "A", phone: "00977 9800000001" }).mapped.phone).toBe("+977-9800000001");
  });

  it.each([
    [{ email: "a@example.com" }, "No name"],
    [{ first_name: "A" }, "No phone and no email"],
    [{ first_name: "A", email: "not-an-email" }, "Email is not valid"],
    [{ first_name: "A", phone: "12" }, "Phone number is not valid"],
    [{ first_name: "A", phone: "call me" }, "Phone number is not valid"],
  ])("finds the mistake in %o", (values, problem) => {
    const r = checkRow(values);
    expect(r.problem).toBe(problem);
    expect(r.email_key).toBeNull();
  });
});
