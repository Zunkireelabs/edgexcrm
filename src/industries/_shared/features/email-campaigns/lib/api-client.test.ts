// EDGEX-316: a refused campaign says what is wrong in plain words, never "Validation failed" or a technical field name.
import { describe, it, expect, vi, afterEach } from "vitest";
import { emailBlastGet, emailBlastSend, EmailBlastApiError } from "./api-client";

afterEach(() => vi.unstubAllGlobals());

async function refusal(path: string, error: unknown, status = 422): Promise<EmailBlastApiError> {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status, json: async () => ({ error }) })));
  return emailBlastSend(`/api/v1/email-blasts${path}`, "POST", {}).then(
    () => { throw new Error("did not throw"); },
    (e: EmailBlastApiError) => e,
  );
}
const invalid = (details: unknown) => ({ code: "VALIDATION_ERROR", message: "Validation failed", details });
const said = async (path: string, details: unknown) => (await refusal(path, invalid(details))).message;

const LONG = "Must be at most 200 characters";
const FILTER = "The audience filter is not valid. Check it and try again.";

describe("validation errors in plain words", () => {
  it.each([
    ["/b/preview", { design: ["{{city}} is still in: the heading. Write your message first."] }, "{{city}} is still in: the heading. Write your message first."],
    ["/b/schedule", { send_at_local: ["A valid date and time is required"] }, "A valid date and time is required"],
    ["/b/preview", { subject_template: ["subject_template is required"] }, "Write a subject first."],
    ["/b/preview", { body_template: ["body_template is required"] }, "Write your message first."],
    ["/b/send", { body: ["Blast subject and body must not be empty before sending"] }, "Write a subject and a message first."],
    ["/b/schedule", { body: ["Blast subject and body must not be empty before sending"] }, "Write a subject and a message first."],
    ["/b", { name: [LONG] }, `Campaign name: ${LONG}`],
    ["/b", { subject_template: [LONG] }, `Subject: ${LONG}`],
    ["/b", { from_name_override: ["Must be at most 120 characters"] }, "From name: Must be at most 120 characters"],
    ["/b", { audience_filter: ["Required"] }, FILTER],
    ["/b/preview", { stage: ["operator is not allowed on field stage"] }, FILTER],
    ["/b/audience-count", { name: ["is_none_of requires at least one value"] }, FILTER],
    ["/b/audience-preview", { email: ["unknown filter field"] }, FILTER],
  ])("%s %j", async (path, details, expected) => {
    expect(await said(path, details)).toBe(expected);
  });

  it("works on a GET too", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 422, json: async () => ({ error: invalid({ design: ["Fix it."] }) }) })));
    await expect(emailBlastGet("/api/v1/email-blasts/b")).rejects.toThrow("Fix it.");
  });

  it("shows every problem, each once", async () => {
    expect(await said("/b/preview", { email: ["bad"], stage: ["bad"], design: ["Write your message first"] })).toBe(`${FILTER} Write your message first.`);
  });

  it.each([
    ["no details", undefined],
    ["empty details", {}],
    ["an empty list", { design: [] }],
    ["not a list", { design: "nope" }],
    ["not strings", { design: [{ a: 1 }] }],
    ["a string", "nope"],
    ["an unknown field elsewhere", { max_recipients_per_blast: ["Must be an integer"] }],
    ["a request with nothing to change", { body: ["No editable fields provided"] }],
  ])("keeps the server's message for %s", async (_name, details) => {
    expect(await said("/b", details)).toBe("Validation failed");
  });

  it("keeps code and details, and leaves other errors alone", async () => {
    const details = { design: ["Fix it."] };
    expect(await refusal("/b/preview", invalid(details))).toMatchObject({ code: "VALIDATION_ERROR", details });
    const conflict = await refusal("/b/send", { code: "CONFLICT", message: "Only a draft campaign can be sent", details }, 409);
    expect(conflict.message).toBe("Only a draft campaign can be sent");
  });
});
