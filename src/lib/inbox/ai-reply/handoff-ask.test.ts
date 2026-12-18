import { describe, it, expect } from "vitest";
import { handoffAsk, isCounselorRequest, COUNSELOR_REQUEST_TEXT } from "./handoff-ask";

describe("handoffAsk", () => {
  it("asks for name and phone when both are missing (a generated handle is not a name)", () => {
    expect(handoffAsk({ contact_display_name: "dawn-night-642", contact_phone: null }, {})).toBe("name_phone");
    expect(handoffAsk({}, null)).toBe("name_phone");
  });
  it("asks only for what is missing", () => {
    expect(handoffAsk({ contact_display_name: "Sita", contact_phone: null }, {})).toBe("phone");
    expect(handoffAsk({ contact_display_name: null, contact_phone: "+9779800000000" }, {})).toBe("name");
  });
  it("an email counts as a way to reach them", () => {
    expect(handoffAsk({ contact_display_name: "Sita", contact_phone: null }, { contact_email: "s@example.com" })).toBeUndefined();
  });
  it("asks nothing when both are known", () => {
    expect(handoffAsk({ contact_display_name: "Sita", contact_phone: "+9779800000000" }, {})).toBeUndefined();
  });
});

describe("isCounselorRequest", () => {
  it("matches the counselor row's message, ignoring case and punctuation", () => {
    expect(isCounselorRequest(COUNSELOR_REQUEST_TEXT)).toBe(true);
    expect(isCounselorRequest("i'd like to talk to a counselor!")).toBe(true);
    expect(isCounselorRequest("Study in the UK\nI'd like to talk to a counselor")).toBe(true);
  });
  it("does not match other questions", () => {
    expect(isCounselorRequest("Can a counselor help with my visa?")).toBe(false);
    expect(isCounselorRequest("I'd like to talk to a counselor about the UK")).toBe(false);
  });
});
