import { describe, it, expect } from "vitest";
import {
  explainMetaError,
  formatStoredError,
  isRetryableStoredError,
  displayStoredError,
  messageForCode,
  MetaSendError,
} from "./meta-errors";

const body = (code: number, message = "meta says") => ({ error: { code, message } });

describe("explainMetaError — every mapped code", () => {
  const cases: [number[], RegExp][] = [
    [[131047], /More than 24 hours since the student last messaged/],
    [[131026], /couldn't deliver to this number/],
    [[0, 190], /access token is expired or invalid/],
    [[3, 10, 200, 131005], /missing a permission/],
    [[131042], /payment problem/],
    [[131045, 133010], /isn't registered yet/],
    [[133016], /Too many registration attempts/],
    [[4, 80007, 130429, 131056], /Sending too fast/],
    [[2, 131000, 131016, 133004], /temporary problem/],
    [[131048], /restricted for sending too much spam/],
    [[131049], /protect engagement/],
    [[131050], /stopped marketing messages/],
    [[368, 131031], /restricted by Meta/],
    [[131057], /in maintenance/],
    [[131051, 131052, 131053], /can't be sent on WhatsApp/],
    [[100, 131008, 131009, 131021], /rejected the message as invalid/],
  ];
  for (const [codes, re] of cases) {
    it(`${codes.join(", ")} → ${re}`, () => {
      for (const code of codes) {
        const e = explainMetaError(400, body(code));
        expect(e.code).toBe(code);
        expect(e.message).toMatch(re);
      }
    });
  }

  it("132000–132016 → Template problem: <Meta's title>", () => {
    expect(explainMetaError(400, body(132001, "Template name does not exist")).message).toBe(
      "Template problem: Template name does not exist."
    );
    expect(explainMetaError(400, body(132016, "Paused")).message).toBe("Template problem: Paused.");
  });

  it("an unknown code → Meta's own message; no message → the HTTP fallback", () => {
    expect(explainMetaError(400, body(999999, "Something odd")).message).toBe("Something odd");
    expect(explainMetaError(400, { error: { code: 999999 } }).message).toBe("WhatsApp send failed (HTTP 400).");
  });
});

describe("explainMetaError — retryable set", () => {
  it("exactly 2, 4, 80007, 130429, 131000, 131016, 131056, 133004 are retryable", () => {
    const retryable = [2, 4, 80007, 130429, 131000, 131016, 131056, 133004];
    for (const code of retryable) expect(explainMetaError(400, body(code)).retryable).toBe(true);
    for (const code of [1, 0, 3, 10, 100, 190, 200, 368, 131026, 131047, 131048, 131049, 131050, 130403, 132001, 133016]) {
      expect(explainMetaError(400, body(code)).retryable).toBe(false);
    }
  });

  it("an HTTP 5xx with no code → temporary + retryable; a 5xx with a non-retryable code is not", () => {
    expect(explainMetaError(503, "")).toEqual({ code: null, message: "WhatsApp had a temporary problem. Retry in a moment.", retryable: true });
    expect(explainMetaError(500, body(190)).retryable).toBe(false);
  });

  it("tolerates a non-JSON, empty or odd body", () => {
    expect(explainMetaError(400, "<html>bad gateway</html>")).toEqual({ code: null, message: "WhatsApp send failed (HTTP 400).", retryable: false });
    expect(explainMetaError(400, "")).toMatchObject({ code: null, retryable: false });
    expect(explainMetaError(400, null)).toMatchObject({ code: null, retryable: false });
    expect(explainMetaError(400, JSON.stringify(body(131047)))).toMatchObject({ code: 131047 });
    expect(explainMetaError(400, { error: { code: "131047" } }).code).toBeNull();
  });

  it("falls back to error_data.details when there's no message", () => {
    expect(explainMetaError(400, { error: { code: 777, error_data: { details: "detail text" } } }).message).toBe("detail text");
  });
});

describe("stored errors", () => {
  it("formatStoredError adds [code] only when there is one", () => {
    expect(formatStoredError(131000, "Temp")).toBe("[131000] Temp");
    expect(formatStoredError(null, "Plain")).toBe("Plain");
  });

  it("isRetryableStoredError round-trips formatStoredError", () => {
    expect(isRetryableStoredError(formatStoredError(131000, "x"))).toBe(true);
    expect(isRetryableStoredError(formatStoredError(131047, "x"))).toBe(false);
    expect(isRetryableStoredError(formatStoredError(null, "x"))).toBe(false);
    expect(isRetryableStoredError(null)).toBe(false);
    expect(isRetryableStoredError("WhatsApp send failed (400): [131000]")).toBe(false); // code must lead
  });

  it("displayStoredError strips the [code] prefix", () => {
    expect(displayStoredError("[131026] WhatsApp couldn't deliver")).toBe("WhatsApp couldn't deliver");
    expect(displayStoredError("No code here")).toBe("No code here");
  });

  it("messageForCode is shared wording: a known code ignores the title, unknown uses it, nothing → null", () => {
    expect(messageForCode(131026, "Message undeliverable")).toMatch(/couldn't deliver/);
    expect(messageForCode(888, "Meta title")).toBe("Meta title");
    expect(messageForCode(null, null)).toBeNull();
  });

  it("MetaSendError carries code and retryable", () => {
    const e = new MetaSendError({ code: 4, message: "m", retryable: true });
    expect(e).toBeInstanceOf(Error);
    expect([e.name, e.code, e.retryable, e.message]).toEqual(["MetaSendError", 4, true, "m"]);
  });
});
