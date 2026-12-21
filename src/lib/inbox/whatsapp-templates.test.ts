import { describe, it, expect, vi, afterEach } from "vitest";
import {
  toSupported,
  validateParams,
  renderText,
  buildTemplateContent,
  listTemplates,
  validateNewTemplate,
  buildCreatePayload,
  type NewTemplateInput,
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
      name: "intake", languageCode: "en", category: "MARKETING",
      components: [
        { type: "header", parameters: [{ type: "text", text: "Ram" }] },
        { type: "body", parameters: [{ type: "text", text: "UK" }, { type: "text", text: "Monday" }] },
      ],
    });
    expect(buildTemplateContent(supportedOf("hello").supported[0], { header: [], body: [] })).toEqual({ name: "hello_world", languageCode: "en_US", category: "UTILITY" });
  });
});

describe("listTemplates", () => {
  afterEach(() => vi.unstubAllGlobals());
  const TOKEN = "EAAG-secret-token-123";

  it("asks for APPROVED templates with the token in the header, and follows paging.next up to 5 pages", async () => {
    const fetchMock = vi.fn(async (url: string) => ({
      ok: true, status: 200,
      text: async () => JSON.stringify({ data: [{ name: `t-${url.length}`, language: "en" }], paging: { next: `${url}&p` } }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await listTemplates({ wabaId: "waba1", token: TOKEN, status: "APPROVED" });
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
      const res = await listTemplates({ wabaId: "waba1", token: TOKEN, status: "APPROVED" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(res.ok && res.templates.map((t) => t.name)).toEqual(["a"]);
    }
  });

  it("a Graph error becomes plain words, with no token in it (even if Meta echoes it)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: false, status: 400,
      text: async () => JSON.stringify({ error: { code: 100, message: `Invalid parameter for token ${TOKEN}` } }),
    })));
    const res = await listTemplates({ wabaId: "waba1", token: TOKEN, status: "APPROVED" });
    expect(res.ok).toBe(false);
    const message = (res as { message: string }).message;
    expect(message).toBe("WhatsApp rejected the message as invalid.");
    expect(message).not.toContain(TOKEN);

    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: false, status: 400,
      text: async () => JSON.stringify({ error: { code: 99999, message: `Bad token ${TOKEN}` } }),
    })));
    const echoed = await listTemplates({ wabaId: "waba1", token: TOKEN, status: "APPROVED" });
    expect((echoed as { message: string }).message).not.toContain(TOKEN);
  });
});

describe("listTemplates without a status filter (2b manager)", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("asks for every status, with id, status and rejected_reason", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: [{ name: "a", status: "REJECTED", rejected_reason: "INVALID_FORMAT" }] }) }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await listTemplates({ wabaId: "waba1", token: "t" });
    const url = (fetchMock.mock.calls[0] as unknown as [string])[0];
    expect(url).toMatch(/\/waba1\/message_templates\?fields=name,language,category,components,parameter_format,id,status,rejected_reason&limit=100$/);
    expect(url).not.toContain("status=APPROVED");
    expect(res.ok && res.templates[0]).toMatchObject({ status: "REJECTED", rejected_reason: "INVALID_FORMAT" });
  });
});

describe("validateNewTemplate (Meta's rules, before anything is sent)", () => {
  const good = (): NewTemplateInput => ({
    name: "edgex_stage_check", language: "en", category: "UTILITY",
    headerText: "Update for {{1}}", bodyText: "Hi {{1}}, your {{2}} application has an update. Reply to continue.", footerText: "Admizz",
    examples: { header: ["Ram"], body: ["Ram", "UK"] },
  });
  const withOver = (over: Partial<NewTemplateInput>) => validateNewTemplate({ ...good(), ...over });

  it("accepts a valid template (and one with no header/footer/blanks, language en_US)", () => {
    expect(validateNewTemplate(good())).toBeNull();
    expect(withOver({ headerText: "", footerText: undefined, bodyText: "Hello there.", examples: { header: [], body: [] }, language: "en_US" })).toBeNull();
  });
  it.each([
    ["bad name (capitals / spaces / empty)", { name: "Stage Check" }, /Name/],
    ["bad name (empty)", { name: "" }, /Name/],
    ["bad language", { language: "english" }, /Language/],
    ["AUTHENTICATION refused", { category: "AUTHENTICATION" }, /Category/],
    ["header with 2 blanks", { headerText: "{{1}} and {{2}}", examples: { header: ["a", "b"], body: ["Ram", "UK"] } }, /Header: at most one blank/],
    ["header too long", { headerText: "x".repeat(61) }, /Header: at most 60/],
    ["body starting with a blank", { bodyText: "{{1}}, your {{2}} file.", examples: { header: ["Ram"], body: ["a", "b"] } }, /start or end/],
    ["body ending with a blank", { bodyText: "Hi {{1}}, see {{2}}", examples: { header: ["Ram"], body: ["a", "b"] } }, /start or end/],
    ["gap in numbering", { bodyText: "Hi {{1}}, see {{3}} now." }, /no gaps/],
    ["named blank", { bodyText: "Hi {{name}} now." }, /no gaps/],
    ["missing body", { bodyText: "  " }, /Body: write/],
    ["body too long", { bodyText: "x".repeat(1025), examples: { header: ["Ram"], body: [] } }, /1024/],
    ["missing example", { examples: { header: ["Ram"], body: ["Ram", " "] } }, /example for every blank/],
    ["example count wrong", { examples: { header: [], body: ["Ram", "UK"] } }, /example for every blank/],
    ["footer with a blank", { footerText: "Bye {{1}}" }, /Footer: can't have blanks/],
    ["footer too long", { footerText: "x".repeat(61) }, /Footer: at most 60/],
  ] as const)("rejects %s", (_label, over, msg) => {
    expect(withOver(over as Partial<NewTemplateInput>)).toMatch(msg);
  });
  it("refuses wrong types from a client instead of throwing", () => {
    expect(validateNewTemplate({ ...good(), bodyText: 5 } as unknown as NewTemplateInput)).toBe("Fill in the template.");
    expect(validateNewTemplate(null as unknown as NewTemplateInput)).toBe("Fill in the template.");
    expect(withOver({ examples: { header: "Ram", body: ["Ram", "UK"] } as unknown as NewTemplateInput["examples"] })).toMatch(/example/);
  });
});

describe("buildCreatePayload", () => {
  it("is Meta's create shape: HEADER TEXT + examples, BODY + body_text [[…]], FOOTER, trimmed", () => {
    expect(
      buildCreatePayload({
        name: "edgex_stage_check", language: "en", category: "UTILITY",
        headerText: " Update for {{1}} ", bodyText: "Hi {{1}}, your application has an update. Reply to continue.", footerText: "Admizz",
        examples: { header: [" Ram "], body: ["Ram"] },
      }),
    ).toEqual({
      name: "edgex_stage_check", language: "en", category: "UTILITY",
      components: [
        { type: "HEADER", format: "TEXT", text: "Update for {{1}}", example: { header_text: ["Ram"] } },
        { type: "BODY", text: "Hi {{1}}, your application has an update. Reply to continue.", example: { body_text: [["Ram"]] } },
        { type: "FOOTER", text: "Admizz" },
      ],
    });
  });
  it("no header, no footer, no blanks: just the BODY without an example", () => {
    expect(buildCreatePayload({ name: "n", language: "en", category: "MARKETING", bodyText: "Hello.", examples: { header: [], body: [] } }).components).toEqual([
      { type: "BODY", text: "Hello." },
    ]);
  });
});
