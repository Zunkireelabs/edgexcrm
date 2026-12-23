// EDGEX-287: one place for the quick-reply limits, used by POST and PATCH.
import { containsHiddenValue, HIDDEN_VALUE_MESSAGE } from "./hidden-values";

export const QUICK_REPLY_TITLE_MAX = 60;
export const QUICK_REPLY_BODY_MAX = 1000;

export function validateQuickReply(body: Record<string, unknown>, partial = false) {
  const errors: Record<string, string[]> = {};
  const out: { title?: string; body?: string } = {};
  const check = (key: "title" | "body", max: number) => {
    const v = body[key];
    if (v === undefined && partial) return;
    if (typeof v !== "string" || !v.trim()) errors[key] = [`${key} is required`];
    else if (v.trim().length > max) errors[key] = [`${key} must be at most ${max} characters`];
    else if (containsHiddenValue(v)) errors[key] = [HIDDEN_VALUE_MESSAGE];
    else out[key] = v.trim();
  };
  check("title", QUICK_REPLY_TITLE_MAX);
  check("body", QUICK_REPLY_BODY_MAX);
  return { errors, values: out };
}
