import { describe, it, expect } from "vitest";
import { buildQuestion } from "./question";

const c = (t: string) => ({ author_type: "customer", content_text: t });

describe("buildQuestion", () => {
  it("joins the visitor's burst since the last reply", () => {
    expect(buildQuestion([c("Study in the UK"), c("Ok"), c("Fast")])).toBe("Study in the UK\nOk\nFast");
  });
  it("only uses what came after the last reply (from the AI or a person)", () => {
    const msgs = [c("old question"), { author_type: "ai_agent", content_text: "old answer" }, c("new one"), c("and this")];
    expect(buildQuestion(msgs)).toBe("new one\nand this");
    expect(buildQuestion([c("a"), { author_type: "human_agent", content_text: "hi" }, c("b")])).toBe("b");
  });
  it("ignores team-only system notes, even in the middle of a burst", () => {
    expect(buildQuestion([c("a"), { author_type: "system", content_text: "Manish accepted this chat" }, c("b")])).toBe("a\nb");
  });
  it("skips empty messages and returns empty when the visitor said nothing new", () => {
    expect(buildQuestion([c("  "), { author_type: "customer", content_text: null }])).toBe("");
    expect(buildQuestion([{ author_type: "ai_agent", content_text: "x" }])).toBe("");
  });
  it("keeps the newest words when it is longer than the limit", () => {
    const out = buildQuestion([c("a".repeat(400)), c("b".repeat(400))], 500);
    expect(out.length).toBeLessThanOrEqual(500);
    expect(out.endsWith("b".repeat(400))).toBe(true);
  });

  describe("the cap: at most 3 lines, only from the last 10 minutes", () => {
    const NOW = Date.parse("2026-12-02T10:00:00Z");
    const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();
    const line = (t: string, minAgo: number) => ({ author_type: "customer", content_text: t, created_at: at(minAgo) });

    it("keeps only the last 3 lines", () => {
      const msgs = [line("one", 5), line("two", 4), line("three", 3), line("four", 2), line("five", 1)];
      expect(buildQuestion(msgs, 500, NOW)).toBe("three\nfour\nfive");
    });
    it("drops lines older than 10 minutes", () => {
      const msgs = [line("stale", 30), line("also stale", 11), line("fresh", 2), line("hello", 0)];
      expect(buildQuestion(msgs, 500, NOW)).toBe("fresh\nhello");
    });
    it("always keeps the newest line, even when it is older than 10 minutes", () => {
      expect(buildQuestion([line("hello", 45)], 500, NOW)).toBe("hello");
    });
    it("a stale pile of unanswered messages no longer turns a 'hello' into a long question", () => {
      const msgs = [line("what is the fee", 50), line("hello??", 40), line("anyone?", 35), line("hello", 0)];
      expect(buildQuestion(msgs, 500, NOW)).toBe("hello");
    });
    it("lines without a time count as recent (older callers keep working)", () => {
      expect(buildQuestion([c("a"), c("b"), c("c"), c("d")], 500, NOW)).toBe("b\nc\nd");
    });
  });
});
