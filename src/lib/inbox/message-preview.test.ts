import { describe, it, expect } from "vitest";
import { messagePreview } from "./message-preview";

describe("messagePreview (EDGEX-278)", () => {
  it("text wins, capped at 200", () => {
    expect(messagePreview("hello", [])).toBe("hello");
    expect(messagePreview("x".repeat(300), [])).toHaveLength(200);
  });
  it("a caption beats the attachment label", () => {
    expect(messagePreview("my passport", [{ type: "image" }])).toBe("my passport");
  });
  it("labels media with no text", () => {
    expect(messagePreview(null, [{ type: "image" }])).toBe("Photo");
    expect(messagePreview("  ", [{ type: "video" }])).toBe("Video");
    expect(messagePreview("", [{ type: "audio" }])).toBe("Audio");
    expect(messagePreview(undefined, [{ type: "sticker" }])).toBe("Sticker");
  });
  it("documents carry the filename when there is one", () => {
    expect(messagePreview(null, [{ type: "document", filename: "cv.pdf" }])).toBe("Document · cv.pdf");
    expect(messagePreview(null, [{ type: "document", filename: null }])).toBe("Document");
  });
  it("nothing → null", () => {
    expect(messagePreview(null, [])).toBeNull();
    expect(messagePreview("", undefined)).toBeNull();
  });
});
