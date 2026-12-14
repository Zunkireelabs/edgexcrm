import { describe, it, expect, vi, afterEach } from "vitest";
import {
  toSupported,
  validateParams,
  renderText,
  buildTemplateContent,
  listApprovedTemplates,
  type RawTemplate,
  type Template,
} from "./whatsapp-templates";

const body = (text: string, example?: string[]) => ({ type: "BODY", text, ...(example && { example: { body_text: [example] } }) });

const RAW: Record<string, RawTemplate> = {
  hello: { name: "hello_world", language: "en_US", category: "UTILITY", components: [{ type: "HEADER", format: "TEXT", text: "Hello World" }, body("Welcome!"), { type: "FOOTER", text: "Sample footer" }] },
  filled: {
    name: "intake", language: "en", category: "MARKETING", parameter_format: "POSITIONAL",
    components: [
      { type: "HEADER", format: "TEXT", text: "Hi {{1}}", example: { header_text: ["Ram"] } },
      body("Your {{1}} visit is on {{2}}.", ["UK", "Monday"]),
      { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY" }, { type: "PHONE_NUMBER" }, { type: "URL", url: "https://admizz.com" }] },
    ],
  },
  // unsupported, one of each kind
  mediaHeader: { name: "m", language: "en", components: [{ type: "HEADER", format: "IMAGE" }, body("x")] },
  locationHeader: { name: "l", language: "en", components: [{ type: "HEADER", format: "LOCATION" }, body("x")] },
  named: { name: "n", language: "en", parameter_format: "NAMED", components: [body("Hi {{first_name}}")] },
  namedInline: { name: "n2", language: "en", components: [body("Hi {{first_name}}")] },
  urlVar: { name: "u", language: "en", components: [body("x"), { type: "BUTTONS", buttons: [{ type: "URL", url: "https://x.com/{{1}}" }] }] },
  carousel: { name: "c", language: "en", components: [body("x"), { type: "CAROUSEL" }] },
  otp: { name: "o", language: "en", category: "AUTHENTICATION", components: [body("{{1}} is your code"), { type: "BUTTONS", buttons: [{ type: "OTP" }] }] },
  copyCode: { name: "cc", language: "en", components: [body("x"), { type: "BUTTONS", buttons: [{ type: "COPY_CODE" }] }] },
  flow: { name: "f", language: "en", components: [body("x"), { type: "BUTTONS", buttons: [{ type: "FLOW" }] }] },
  gap: { name: "g", language: "en", components: [body("{{1}} and {{3}}")] },
  twoHeaderParams: { name: "h2", language: "en", components: [{ type: "HEADER", format: "TEXT", text: "{{1}} {{2}}" }, body("x")] },
};

const supportedOf = (...keys: string[]) => toSupported(keys.map((k) => RAW[k]));
const intake = (): Template => supportedOf("filled").supported[0];

describe("toSupported", () => {
  it("keeps plain and positional templates with text headers and simple buttons", () => {
    const { supported, unsupportedCount } = supportedOf("hello", "filled");
    expect(unsupportedCount).toBe(0);
    expect(supported[0]).toEqual({
      name: "hello_world", language: "en_US", category: "UTILITY", headerText: "Hello World", headerParams: 0, bodyText: "Welcome!", bodyParams: 0,
      footerText: "Sample footer", examples: { header: [], body: [] },
    });
    expect(supported[1]).toMatchObject({ headerParams: 1, bodyParams: 2, examples: { header: ["Ram"], body: ["UK", "Monday"] } });
  });

  it.each(["mediaHeader", "locationHeader", "named", "namedInline", "urlVar", "carousel", "otp", "copyCode", "flow", "gap", "twoHeaderParams"])(
    "counts %s as unsupported and hides it",
    (key) => {
      expect(supportedOf(key)).toEqual({ supported: [], unsupportedCount: 1 });
    },
  );
});

describe("validateParams (Meta 132018 rules)", () => {
  const ok = { header: ["Ram"], body: ["UK", "Monday"] };
  it("accepts filled blanks", () => expect(validateParams(intake(), ok)).toBeNull());
  it("rejects a wrong count", () => {
    expect(validateParams(intake(), { header: ["Ram"], body: ["UK"] })).toMatch(/every blank/);
    expect(validateParams(intake(), { header: [], body: ["UK", "Monday"] })).toMatch(/every blank/);
  });
  it("rejects a blank value (spaces only)", () => expect(validateParams(intake(), { ...ok, body: ["UK", "   "] })).toMatch(/every blank/));
  it("rejects a newline", () => expect(validateParams(intake(), { ...ok, body: ["U\nK", "Monday"] })).toMatch(/new line/));
  it("rejects a tab", () => expect(validateParams(intake(), { ...ok, body: ["U\tK", "Monday"] })).toMatch(/tab/));
  it("rejects 4+ spaces in a row, allows 3", () => {
    expect(validateParams(intake(), { ...ok, body: ["U    K", "Monday"] })).toMatch(/4 or more spaces/);
    expect(validateParams(intake(), { ...ok, body: ["U   K", "Monday"] })).toBeNull();
  });
  it("rejects over 1000 characters", () => expect(validateParams(intake(), { ...ok, body: ["x".repeat(1001), "Monday"] })).toMatch(/1000/));
});

describe("renderText / buildTemplateContent", () => {
  const params = { header: [" Ram "], body: ["UK", "Monday"] };
  it("renderText fills header, body and adds the footer", () => {
    expect(renderText(intake(), params)).toBe("Hi Ram\nYour UK visit is on Monday.");
    const hello = supportedOf("hello").supported[0];
    expect(renderText(hello, { header: [], body: [] })).toBe("Hello World\nWelcome!\nSample footer");
  });
  it("buildTemplateContent sends trimmed text params per component", () => {
    expect(buildTemplateContent(intake(), params)).toEqual({
      name: "intake", languageCode: "en",
      components: [
        { type: "header", parameters: [{ type: "text", text: "Ram" }] },
        { type: "body", parameters: [{ type: "text", text: "UK" }, { type: "text", text: "Monday" }] },
      ],
    });
    expect(buildTemplateContent(supportedOf("hello").supported[0], { header: [], body: [] })).toEqual({ name: "hello_world", languageCode: "en_US" });
  });
});

describe("listApprovedTemplates", () => {
  afterEach(() => vi.unstubAllGlobals());
  const TOKEN = "EAAG-secret-token-123";

  it("asks for APPROVED templates with the token in the header, and follows paging.next up to 5 pages", async () => {
    const fetchMock = vi.fn(async (url: string) => ({
      ok: true, status: 200,
      text: async () => JSON.stringify({ data: [{ name: `t-${url.length}`, language: "en" }], paging: { next: `${url}&p` } }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await listApprovedTemplates({ wabaId: "waba1", token: TOKEN });
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(res.ok && res.templates).toHaveLength(5);
    const [firstUrl, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(firstUrl).toMatch(/\/waba1\/message_templates\?status=APPROVED&fields=name,language,category,components,parameter_format&limit=100$/);
    expect(firstUrl).not.toContain(TOKEN);
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("never follows a paging.next on another host (it would get our token): fetch runs once, page 1 is kept", async () => {
    for (const next of ["https://evil.example/steal?x=1", "http://graph.facebook.com/v27.0/next", "https://graph.facebook.com.evil.example/x"]) {
      const fetchMock = vi.fn(async () => ({
        ok: true, status: 200, text: async () => JSON.stringify({ data: [{ name: "a", language: "en" }], paging: { next } }),
      }));
      vi.stubGlobal("fetch", fetchMock);
      const res = await listApprovedTemplates({ wabaId: "waba1", token: TOKEN });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(res.ok && res.templates.map((t) => t.name)).toEqual(["a"]);
    }
  });

  it("a Graph error becomes plain words, with no token in it (even if Meta echoes it)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: false, status: 400,
      text: async () => JSON.stringify({ error: { code: 100, message: `Invalid parameter for token ${TOKEN}` } }),
    })));
    const res = await listApprovedTemplates({ wabaId: "waba1", token: TOKEN });
    expect(res.ok).toBe(false);
    const message = (res as { message: string }).message;
    expect(message).toBe("WhatsApp rejected the message as invalid.");
    expect(message).not.toContain(TOKEN);

    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: false, status: 400,
      text: async () => JSON.stringify({ error: { code: 99999, message: `Bad token ${TOKEN}` } }),
    })));
    const echoed = await listApprovedTemplates({ wabaId: "waba1", token: TOKEN });
    expect((echoed as { message: string }).message).not.toContain(TOKEN);
  });
});
