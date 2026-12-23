import { describe, it, expect } from "vitest";
import { validateQuickReply } from "./quick-reply-validation";

describe("validateQuickReply: hidden values (EDGEX-307)", () => {
  it.each(["title", "body"])("are refused in the %s", (field) => {
    const { errors } = validateQuickReply({ title: "Hi", body: "Hello", [field]: "call 98•• ••• 001" });
    expect(Object.keys(errors)).toEqual([field]);
  });
});
