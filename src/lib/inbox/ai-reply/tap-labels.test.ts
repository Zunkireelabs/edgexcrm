import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ NotificationTypes: {}, upsertThreadNotification: vi.fn() }));
vi.mock("@/lib/inbox/send-message", () => ({ sendMessage: vi.fn() }));

import { clearTapLabels, isTapOfLastCards, normalizeTapLabel, rememberTapLabels, tapLabelsOf } from "./tap-labels";
import { dispatchVisitorTurn, type DispatchHooks, type VisitorTurn } from "./dispatch";
import { lagMs, parseProviderTimestamp } from "./timing";
import type { ZkBlock } from "./blocks";

const chips: ZkBlock = { type: "quick_chips", chips: [{ label: "Find the right country" }, { label: "Talk to a counselor" }] };
const tiles = { type: "journey_cards", tiles: [{ title: "Compare costs", description: "d" }] } as unknown as ZkBlock;
const choice = { type: "choice_cards", multi: false, options: [{ label: "Bachelor's" }, { label: "Master's" }] } as unknown as ZkBlock;

beforeEach(() => clearTapLabels());

describe("tap labels", () => {
  it("collects chips, tile titles and choice options only", () => {
    expect(tapLabelsOf([chips, tiles, choice, { type: "lead_form" }])).toEqual(["Find the right country", "Talk to a counselor", "Compare costs", "Bachelor's", "Master's"]);
  });
  it("an exact label of the newest cards is a tap; case, spaces and punctuation are tolerated", () => {
    rememberTapLabels("c1", [chips, tiles, choice]);
    for (const t of ["Find the right country", "  find the RIGHT   country! ", "Compare costs", "Master's"]) expect(isTapOfLastCards("c1", t)).toBe(true);
    expect(isTapOfLastCards("c1", "Find the right country")).toBe(true);
    expect(isTapOfLastCards("c1", "FIND the right country.")).toBe(true);
    expect(isTapOfLastCards("c1", "Master's")).toBe(true);
  });
  it("a near-miss, a typed question, empty text or another chat is not a tap", () => {
    rememberTapLabels("c1", [chips]);
    expect(isTapOfLastCards("c1", "Find the right country for me")).toBe(false);
    expect(isTapOfLastCards("c1", "How much is UK tuition?")).toBe(false);
    expect(isTapOfLastCards("c1", "")).toBe(false);
    expect(isTapOfLastCards("c1", null)).toBe(false);
    expect(isTapOfLastCards("c2", "Find the right country")).toBe(false);
  });
  it("only the NEWEST AI message counts: new cards replace old ones; a message without cards clears them", () => {
    rememberTapLabels("c1", [chips]);
    rememberTapLabels("c1", [choice]);
    expect(isTapOfLastCards("c1", "Find the right country")).toBe(false);
    expect(isTapOfLastCards("c1", "Master's")).toBe(true);
    rememberTapLabels("c1", undefined);
    expect(isTapOfLastCards("c1", "Master's")).toBe(false);
  });
  it("forgets after 30 minutes (and after a restart nothing is known: the normal quiet period)", () => {
    rememberTapLabels("c1", [chips], 1000);
    expect(isTapOfLastCards("c1", "Find the right country", 1000 + 29 * 60_000)).toBe(true);
    expect(isTapOfLastCards("c1", "Find the right country", 1000 + 31 * 60_000)).toBe(false);
  });
  it("normalizeTapLabel keeps other scripts (Nepali) intact", () => {
    expect(normalizeTapLabel("  देश छान्नुहोस्! ")).toBe("देश छान्नुहोस्");
  });
});

describe("dispatch: a tap starts the AI with no quiet period, everything else keeps it", () => {
  const hooks = () => ({ serverEnabled: () => true, scheduleAi: vi.fn(), scheduleOffChat: vi.fn(), scheduleAttachmentAck: vi.fn() }) as unknown as DispatchHooks & { scheduleAi: ReturnType<typeof vi.fn> };
  const turn = (over: Partial<VisitorTurn> = {}): VisitorTurn => ({ tenantId: "t1", conversationId: "c1", provider: "chatwoot", aiAutonomy: "autonomous", assigneeType: "unassigned", attachmentOnly: false, ...over });
  it("tap → debounceMs 0; typed → default; timing fields are passed along", () => {
    rememberTapLabels("c1", [chips]);
    const h = hooks();
    dispatchVisitorTurn(turn({ text: "Find the right country", receivedAt: 5, createdAtMs: 1 }), h);
    expect(h.scheduleAi).toHaveBeenLastCalledWith({ tenantId: "t1", conversationId: "c1", receivedAt: 5, createdAtMs: 1 }, { debounceMs: 0 });
    dispatchVisitorTurn(turn({ text: "hello there" }), h);
    expect(h.scheduleAi.mock.calls.at(-1)![1]).toBeUndefined();
  });
  it("a tap while the chat is handed over still takes the off-chat path (no AI)", () => {
    rememberTapLabels("c1", [chips]);
    const h = hooks();
    expect(dispatchVisitorTurn(turn({ text: "Find the right country", aiAutonomy: "off" }), h)).toBe("off_chat");
    expect(h.scheduleAi).not.toHaveBeenCalled();
  });
});

describe("timing helpers", () => {
  it("lagMs: the difference, null when a side is missing, never negative nonsense", () => {
    expect(lagMs(1000, 3500)).toBe(2500);
    expect(lagMs(null, 3500)).toBeNull();
    expect(lagMs(1000, undefined)).toBeNull();
    expect(lagMs(10_000, 9_000)).toBe(0);
    expect(lagMs(1_000_000, 10)).toBeNull();
  });
  it("parseProviderTimestamp: epoch seconds, epoch ms, ISO; null when missing or unparseable", () => {
    expect(parseProviderTimestamp("1764669000")).toBe(1764669000000);
    expect(parseProviderTimestamp(1764669000)).toBe(1764669000000);
    expect(parseProviderTimestamp("1764669000123")).toBe(1764669000123);
    expect(parseProviderTimestamp("2026-11-18T12:51:33.785Z")).toBe(Date.parse("2026-11-18T12:51:33.785Z"));
    expect(parseProviderTimestamp(null)).toBeNull();
    expect(parseProviderTimestamp("")).toBeNull();
    expect(parseProviderTimestamp("nope")).toBeNull();
  });
});
