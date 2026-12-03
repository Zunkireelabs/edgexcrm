// Guards the order that makes a visitor's reply fast: the AI run is scheduled right after the message row exists, BEFORE the unread
// bump and the bell notification (which used to delay it by about 3 seconds). Source-level, so it needs no database.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (f: string) => readFileSync(join(__dirname, f), "utf8");

describe("process-inbound: schedule early", () => {
  const src = read("process-inbound.ts");
  it("dispatchVisitorTurn runs after the message insert and attachment resolution, before the unread bump and the notification", () => {
    const insert = src.indexOf('mark("message_inserted")');
    const attachments = src.indexOf("resolveAndStoreAttachments(");
    const dispatch = src.indexOf("dispatchVisitorTurn({");
    const bump = src.indexOf("const bumpUnread");
    const notify = src.indexOf("resolveInboundRecipients(supabase");
    expect(insert).toBeGreaterThan(0);
    expect(dispatch).toBeGreaterThan(insert);
    expect(dispatch).toBeGreaterThan(attachments);
    expect(dispatch).toBeLessThan(bump);
    expect(dispatch).toBeLessThan(notify);
  });
  it("a duplicate (already processed) event returns before anything is scheduled", () => {
    expect(src.indexOf("if (isDuplicate) return;")).toBeLessThan(src.indexOf("dispatchVisitorTurn({"));
  });
  it("logs one 'Inbound processing timing' line with step marks, never the visitor's words", () => {
    expect(src).toContain('"Inbound processing timing"');
    const line = src.slice(src.indexOf("logger.info(\n    { conversationId, queuedMs"), src.indexOf('"Inbound processing timing"'));
    expect(line).not.toMatch(/content_text|contentText/);
  });
});

describe("send-message: the two writes after the post run together and are timed", () => {
  const src = read("send-message.ts");
  it("updates the message row and the conversation in one Promise.all", () => {
    const i = src.indexOf("await Promise.all([");
    expect(i).toBeGreaterThan(0);
    expect(src.slice(i, i + 900)).toContain('.from("messages")');
    expect(src.slice(i, i + 900)).toContain('.from("conversations")');
  });
  it("logs one 'sendMessage timing' line with step marks", () => {
    expect(src).toContain('"sendMessage timing"');
    for (const m of ['mark("loaded")', 'mark("prepared")', 'mark("posted")', 'mark("finalized")']) expect(src).toContain(m);
  });
});
