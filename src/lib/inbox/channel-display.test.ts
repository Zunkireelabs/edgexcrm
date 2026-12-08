import { describe, it, expect } from "vitest";
import { brandChannelName, canSeeSandbox, visibleChannels, visibleConversations } from "./channel-display";

describe("brandChannelName", () => {
  it("fixes brand casing, any case, whole words only", () => {
    expect(brandChannelName("Whatsapp")).toBe("WhatsApp");
    expect(brandChannelName("WHATSAPP business")).toBe("WhatsApp business");
    expect(brandChannelName("admizz instagram")).toBe("admizz Instagram");
    expect(brandChannelName("messenger / EMAIL")).toBe("Messenger / EMAIL");
    expect(brandChannelName("Sandbox (dev)")).toBe("Sandbox (dev)");
    // ordinary words are not brands
    expect(brandChannelName("Admissions email")).toBe("Admissions email");
  });
  it("leaves other words and partial matches alone", () => {
    expect(brandChannelName("Website chat")).toBe("Website chat");
    expect(brandChannelName("emails-team")).toBe("emails-team");
    expect(brandChannelName("mywhatsapp")).toBe("mywhatsapp");
  });
});

describe("sandbox visibility", () => {
  const channels = [{ id: "a", provider: "whatsapp" }, { id: "s", provider: "sandbox" }];
  const rows = [{ id: "1", provider: "whatsapp" }, { id: "2", provider: "sandbox" }];

  it("owners and admins see sandbox channels and their chats", () => {
    for (const role of ["owner", "admin"]) {
      expect(canSeeSandbox(role)).toBe(true);
      expect(visibleChannels(channels, role)).toEqual(channels);
      expect(visibleConversations(rows, role)).toEqual(rows);
    }
  });
  it("everyone else (and an unknown role) does not", () => {
    for (const role of ["counselor", "viewer", "staff", "", null, undefined]) {
      expect(canSeeSandbox(role)).toBe(false);
      expect(visibleChannels(channels, role).map((c) => c.id)).toEqual(["a"]);
      expect(visibleConversations(rows, role).map((r) => r.id)).toEqual(["1"]);
    }
  });
});
