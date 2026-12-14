import { describe, it, expect } from "vitest";
import { applyStatusUpdate } from "./status";
import { fakeSupabase } from "@/test/fake-supabase";
import type { StatusEventResult } from "./adapters/types";

function run(currentStatus: string, s: Partial<StatusEventResult>) {
  const fake = fakeSupabase({
    messages: [{ id: "m1", channel_id: "ch1", provider_message_id: "wamid.1", status: currentStatus, error: null }],
  });
  const status: StatusEventResult = { providerMessageId: "wamid.1", status: "delivered", timestamp: "2026-12-13T10:00:00.000Z", ...s };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return applyStatusUpdate(fake.db as any, "ch1", status).then((outcome) => ({ outcome, row: fake.tables.messages[0] }));
}

describe("applyStatusUpdate — rank matrix", () => {
  const matrix: [string, StatusEventResult["status"], "applied" | "skipped"][] = [
    ["queued", "delivered", "applied"],
    ["sent", "delivered", "applied"],
    ["sent", "read", "applied"],
    ["delivered", "read", "applied"],
    ["delivered", "delivered", "skipped"],
    ["read", "delivered", "skipped"],
    ["read", "read", "skipped"],
    ["queued", "failed", "applied"],
    ["sent", "failed", "applied"],
    ["delivered", "failed", "applied"],
    ["read", "failed", "skipped"],
    ["failed", "failed", "skipped"],
    ["failed", "delivered", "applied"],
  ];
  for (const [current, incoming, expected] of matrix) {
    it(`${current} + ${incoming} → ${expected}`, async () => {
      const { outcome, row } = await run(current, { status: incoming, errorCode: 131026, errorMessage: "Message undeliverable" });
      expect(outcome).toBe(expected);
      expect(row.status).toBe(expected === "applied" ? incoming : current);
    });
  }

  it("delivered/read set their timestamps", async () => {
    expect((await run("sent", { status: "delivered" })).row.delivered_at).toBe("2026-12-13T10:00:00.000Z");
    expect((await run("delivered", { status: "read" })).row.read_at).toBe("2026-12-13T10:00:00.000Z");
  });

  it("failed stores [code] + the shared plain-English reason", async () => {
    const { row } = await run("sent", { status: "failed", errorCode: 131026, errorMessage: "Message undeliverable" });
    expect(row.error).toBe("[131026] WhatsApp couldn't deliver to this number (not on WhatsApp, or can't receive messages).");
  });

  it("failed with an unknown code keeps Meta's title; with nothing at all, a plain default", async () => {
    expect((await run("sent", { status: "failed", errorCode: 777, errorMessage: "Odd thing" })).row.error).toBe("[777] Odd thing");
    expect((await run("sent", { status: "failed", errorCode: null, errorMessage: null })).row.error).toBe(
      "WhatsApp couldn't deliver this message."
    );
  });

  it("not_found when the wamid isn't in this channel (even if another channel has it)", async () => {
    const fake = fakeSupabase({ messages: [{ id: "m1", channel_id: "other", provider_message_id: "wamid.1", status: "sent" }] });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const outcome = await applyStatusUpdate(fake.db as any, "ch1", { providerMessageId: "wamid.1", status: "failed", timestamp: null });
    expect(outcome).toBe("not_found");
    expect(fake.tables.messages[0].status).toBe("sent");
  });
});
