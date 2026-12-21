import { describe, it, expect } from "vitest";
import { splitMarkdownLinks } from "./markdown-links";

describe("splitMarkdownLinks", () => {
  it("turns [title](https url) into a title link and keeps the words around it", () => {
    expect(splitMarkdownLinks("Read [UK Student Visa Bank Balance from Nepal](https://admizzeducation.com/answers/uk-bank) (checked October 2026)")).toEqual([
      { text: "Read " },
      { text: "UK Student Visa Bank Balance from Nepal", url: "https://admizzeducation.com/answers/uk-bank" },
      { text: " (checked October 2026)" },
    ]);
  });
  it("handles two links", () => {
    expect(splitMarkdownLinks("[a](https://x.test/1) and [b](https://x.test/2)").filter((p) => p.url)).toHaveLength(2);
  });
  it("only https: javascript:, http: and data: stay plain text", () => {
    for (const bad of ["[x](javascript:alert(1))", "[x](http://x.test)", "[x](data:text/html,hi)"]) {
      expect(splitMarkdownLinks(bad)).toEqual([{ text: bad }]);
    }
  });
  it("plain text and HTML-looking text pass through untouched", () => {
    expect(splitMarkdownLinks("no links <b>here</b>")).toEqual([{ text: "no links <b>here</b>" }]);
    expect(splitMarkdownLinks("")).toEqual([{ text: "" }]);
  });
});
