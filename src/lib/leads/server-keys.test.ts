import { describe, expect, it } from "vitest";
import { chatLeadKey, refusedOutsideKey } from "./server-keys";

const CHAT = "11111111-1111-4111-8111-111111111111";
const LEAD = "22222222-2222-4222-8222-222222222222";

describe("server-made creation keys", () => {
  it.each([chatLeadKey("chatwoot", CHAT), chatLeadKey("whatsapp", CHAT), chatLeadKey("chatwoot", CHAT, LEAD), chatLeadKey("messenger", CHAT, LEAD)])(
    "refuses %s from outside, in any case and with spaces around it",
    (key) => {
      expect(key.length).toBeLessThanOrEqual(100);
      expect(refusedOutsideKey(key)).not.toBeNull();
      expect(refusedOutsideKey(`  ${key.toUpperCase()} `)).not.toBeNull();
    },
  );
  it("refuses a key that isn't text", () => {
    expect(refusedOutsideKey([chatLeadKey("chatwoot", CHAT)])).not.toBeNull();
    expect(refusedOutsideKey(5)).not.toBeNull();
  });
  it("lets ordinary keys through", () => {
    for (const k of [undefined, null, "", "sess-1-final", `${CHAT}-step-1`, "webchat-hello"]) expect(refusedOutsideKey(k)).toBeNull();
  });
});
