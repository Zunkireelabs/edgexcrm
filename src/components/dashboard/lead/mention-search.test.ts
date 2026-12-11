// EDGEX-252: the @mention picker searches full names with spaces and shows every match.
import { describe, it, expect } from "vitest";
import { matchMentionUsers, readMentionQuery } from "./mention-search";

const u = (name: string | null, email: string) => ({ name, email });
const admin = u("Admizz Admin", "hello@admizz.org");
const ram = u("Ram", "ram@x.com");
const ramThapa = u("Ram Thapa", "ram.thapa@x.com");
const sita = u("Sita Adhikari", "sita@x.com");
const noName = u(null, "ops@x.com");
const users = [sita, admin, ram, ramThapa, noName];

describe("matchMentionUsers", () => {
  it("empty query → everyone, in API order", () => {
    expect(matchMentionUsers(users, "  ")).toEqual(users);
  });
  it("every word must match (multi-word, case-insensitive)", () => {
    expect(matchMentionUsers(users, "AD adm")).toEqual([admin]);
    expect(matchMentionUsers(users, "ram th")).toEqual([ramThapa]);
  });
  it("matches part of the email, including for users with no name", () => {
    expect(matchMentionUsers(users, "hello@")).toEqual([admin]);
    expect(matchMentionUsers(users, "ops")).toEqual([noName]);
  });
  it("names starting with the first word come first", () => {
    // "ad" is inside Sita Adhikari's name, but Admizz Admin's name starts with it.
    expect(matchMentionUsers(users, "ad")).toEqual([admin, sita]);
  });
  it("no cap: 20 users → 20 results", () => {
    const many = Array.from({ length: 20 }, (_, i) => u(`Counselor ${i}`, `c${i}@x.com`));
    expect(matchMentionUsers(many, "counselor")).toHaveLength(20);
  });
});

describe("readMentionQuery", () => {
  const read = (text: string) => readMentionQuery(text, text.length, users);
  it('"@" alone opens with an empty query', () => {
    expect(read("hi @")).toEqual({ start: 3, query: "" });
  });
  it('"@Admizz A" stays open (spaces allowed while someone matches)', () => {
    expect(read("@Admizz A")).toEqual({ start: 0, query: "Admizz A" });
  });
  it('"@Ram Th" stays open while "Ram Thapa" exists, even though "Ram" is a whole label', () => {
    expect(read("@Ram Th")).toEqual({ start: 0, query: "Ram Th" });
  });
  it('"@Admizz Admin please" closes (no one matches "please")', () => {
    expect(read("@Admizz Admin please")).toBeNull();
  });
  it("a finished mention closes: label + space, or label + more text", () => {
    expect(read("@Admizz Admin ")).toBeNull();
    expect(read("@Ram Thapa a")).toBeNull(); // "a" is in the name, but the mention is already complete
  });
  it('"a@b": an @ not at the start or after whitespace is not a mention', () => {
    expect(read("a@b")).toBeNull();
  });
  it("newline, two spaces, or over 40 chars close it", () => {
    expect(read("@Adm\nx")).toBeNull();
    expect(read("@Admizz  A")).toBeNull();
    expect(read(`@${"a".repeat(41)}`)).toBeNull();
  });
  it("reads only up to the cursor", () => {
    expect(readMentionQuery("@Sit and more", 4, users)).toEqual({ start: 0, query: "Sit" });
  });
});
