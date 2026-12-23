import { describe, it, expect } from "vitest";
import { toClientMessage } from "./message-shape";

describe("is_automatic", () => {
  it.each([
    ["whatsapp", "system", { queued_at: "2026-12-16T06:00:00Z" }, true],
    ["whatsapp", "system", { provider_message_id: "wamid.1" }, true], // sent before queued_at existed
    ["whatsapp", "system", {}, false], // a team note
    ["whatsapp", "ai_agent", { queued_at: "2026-12-16T06:00:00Z" }, false],
    ["chatwoot", "system", { queued_at: "2026-12-16T06:00:00Z", provider_message_id: "cw-1" }, false],
  ])("%s %s %o → %s", (provider, author_type, over, want) => {
    expect(toClientMessage({ author_type, ...over }, provider).is_automatic).toBe(want);
  });

  it('keeps "not sent" for a file that never left', () => {
    expect(toClientMessage({ attachments: [{ error: "not sent" }] }, "whatsapp").attachments[0].error).toBe("not sent");
  });
});
