import { describe, it, expect, vi } from "vitest";
import { autoLeadReady, ensureWebsiteChatLead, type AutoLeadConversation, type AutoLeadDeps } from "./auto-lead";

const conv = (over: Partial<AutoLeadConversation> = {}): AutoLeadConversation => ({
  id: "c1",
  lead_id: null,
  provider: "chatwoot",
  contact_display_name: "Sita Rai",
  contact_phone: "+9779800000000",
  meta: { contact_country: "UK and Australia" },
  ...over,
});

function deps(over: Partial<AutoLeadDeps> = {}): AutoLeadDeps {
  return {
    findExistingLead: vi.fn(async () => null),
    createLead: vi.fn(async () => "lead-new"),
    linkConversation: vi.fn(async () => true),
    ...over,
  };
}

describe("autoLeadReady: EDGEX-307", () => {
  it.each(["+977 9841234567", "sita@example.com"])("a phone or email as the name (%s) is not a name", (name) =>
    expect(autoLeadReady(conv({ contact_display_name: name }))).toBe(false));
});

describe("autoLeadReady", () => {
  it("is ready with a name, a country and a phone", () => expect(autoLeadReady(conv())).toBe(true));
  it("is ready with an email instead of a phone", () => expect(autoLeadReady(conv({ contact_phone: null, meta: { contact_country: "UK", contact_email: "s@example.com" } }))).toBe(true));
  it.each([
    ["no name", { contact_display_name: null }],
    ["a generated visitor handle as the name", { contact_display_name: "dawn-night-642" }],
    ["no country", { meta: {} }],
    ["no phone and no email", { contact_phone: null }],
    ["already has a lead", { lead_id: "l1" }],
    ["not a website chat", { provider: "whatsapp" }],
  ])("is not ready with %s", (_label, over) => expect(autoLeadReady(conv(over as Partial<AutoLeadConversation>))).toBe(false));
});

describe("ensureWebsiteChatLead", () => {
  it("creates a lead with the website source, the countries split, and links the chat", async () => {
    const d = deps();
    expect(await ensureWebsiteChatLead(conv(), d)).toBe("lead-new");
    expect(d.createLead).toHaveBeenCalledWith(expect.objectContaining({ first_name: "Sita", last_name: "Rai", phone: "+9779800000000", intake_source: "website", intake_medium: "chat", countries: ["UK", "Australia"] }));
    expect(d.linkConversation).toHaveBeenCalledWith("lead-new");
  });

  it("creates nothing when a detail is missing", async () => {
    const d = deps();
    expect(await ensureWebsiteChatLead(conv({ meta: {} }), d)).toBeNull();
    expect(d.createLead).not.toHaveBeenCalled();
    expect(d.findExistingLead).not.toHaveBeenCalled();
  });

  it("links to an existing lead (same phone or email) and creates no new one", async () => {
    const d = deps({ findExistingLead: vi.fn(async () => "lead-old") });
    expect(await ensureWebsiteChatLead(conv(), d)).toBe("lead-old");
    expect(d.createLead).not.toHaveBeenCalled();
    expect(d.linkConversation).toHaveBeenCalledWith("lead-old");
  });

  it("two events at once make one lead: creation is idempotent per chat and the second link is a no-op", async () => {
    const created = new Map<string, string>();
    let linked = false;
    const shared: AutoLeadDeps = {
      findExistingLead: async () => null,
      createLead: async () => {
        if (!created.has("c1")) created.set("c1", `lead-${created.size + 1}`);
        return created.get("c1")!;
      },
      linkConversation: async () => {
        if (linked) return false;
        linked = true;
        return true;
      },
    };
    const [a, b] = await Promise.all([ensureWebsiteChatLead(conv(), shared), ensureWebsiteChatLead(conv(), shared)]);
    expect(a).toBe(b);
    expect(created.size).toBe(1);
  });

  it("returns null when the lead could not be created", async () => {
    const d = deps({ createLead: vi.fn(async () => null) });
    expect(await ensureWebsiteChatLead(conv(), d)).toBeNull();
    expect(d.linkConversation).not.toHaveBeenCalled();
  });
});
