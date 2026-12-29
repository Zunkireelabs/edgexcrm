// @vitest-environment jsdom
//
// The Outreach page around the lists: the plan's days, the People tab and the two numbers on top.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { answerConfirm } from "@/components/ui/confirm-test-utils";
import { EnrollmentsTable } from "./enrollments-table";
import { OutreachCockpit } from "./outreach-cockpit";
import { peopleLine, planDays, planLine } from "../lib/plan-words";
import { dueLabel } from "../lib/due-label";
import type { Sequence, SequenceStep } from "../hooks/use-sequences";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(global as unknown as { ResizeObserver: typeof ResizeObserverStub }).ResizeObserver = ResizeObserverStub;

vi.mock("next/link", () => ({ default: ({ children, ...p }: React.ComponentProps<"a">) => <a {...p}>{children}</a> }));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuItem: ({ children, onClick }: { children: React.ReactNode; onClick: () => void }) => <button onClick={onClick}>{children}</button>,
}));
vi.mock("./today-worklist", () => ({ TodayWorklist: ({ channel }: { channel: string }) => <div>to send {channel}</div> }));
vi.mock("./sequences-manager", () => ({ SequencesManager: ({ creating }: { creating: boolean }) => <div>{creating ? "creating" : "plans"}</div> }));

const step = (step_order: number, delay_days: number) => ({ id: `s${step_order}`, step_order, delay_days }) as SequenceStep;
const person = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  lead_id: `lead-${id}`,
  assigned_to: "me",
  status: "active",
  stop_reason: null,
  current_step_order: 3,
  email_sequences: { name: "Welcome", email_sequence_steps: [{ count: 3 }] },
  leads: { first_name: id, last_name: "Rai" },
  ...over,
});

let urls: string[];
let patches: string[];
let people: ReturnType<typeof person>[];
let answer: (url: string) => { ok: boolean; body: unknown };

beforeEach(() => {
  urls = [];
  patches = [];
  people = [person("Asha")];
  answer = () => ({ ok: true, body: { data: people, meta: { total: people.length } } });
  globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const u = String(url);
    if (init?.method === "PATCH") {
      patches.push(String(init.body));
      return { ok: true, json: async () => ({}) } as Response;
    }
    urls.push(u);
    const { ok, body } = answer(u);
    return { ok, json: async () => body } as Response;
  }) as typeof fetch;
});
afterEach(cleanup);

describe("words for a plan", () => {
  it("counts days from Day 1, adding each later message's delay", () => {
    expect(planDays([step(2, 2), step(1, 5), step(3, 4)]).map((d) => d.day)).toEqual([1, 3, 7]);
    const plan = { email_sequence_steps: [step(1, 0), step(2, 6)], send_window: null } as unknown as Sequence;
    expect(planLine(plan)).toBe("2 messages over 7 days. You choose who gets it.");
    expect(planLine({ ...plan, email_sequence_steps: [step(1, 0)] })).toBe("1 message. You choose who gets it.");
  });

  it("says replies are not counted when the plan carries on after one", () => {
    expect(peopleLine({ on_reply: "continue" }, { gettingNow: 1, replied: 0 })).toBe("1 person is getting them. Replies not counted.");
    expect(peopleLine({ on_reply: "pause" }, { gettingNow: 2, replied: 0 })).toBe("2 people are getting them. No replies yet.");
  });

  it("reads the day in the company's time zone", () => {
    const now = new Date("2026-03-10T04:00:00Z"); // 10 March in Kathmandu
    expect(dueLabel("2026-03-09T18:30:00Z", "Asia/Kathmandu", now)).toEqual({ text: "Today", late: false });
    expect(dueLabel("2026-03-09T18:00:00Z", "Asia/Kathmandu", now)).toEqual({ text: "1 day late", late: true });
  });
});

describe("People", () => {
  const show = (isAdmin = true, me = "me") =>
    render(<EnrollmentsTable isAdmin={isAdmin} currentUserId={me} channel="email" view="active" onViewChange={vi.fn()} />);

  it("says done, not sent, and never more than the plan has", async () => {
    people = [person("Asha"), person("Bina", { current_step_order: 5, status: "completed" })];
    show();
    await screen.findByText("Asha Rai");
    expect(screen.getAllByText("Welcome, 3 of 3 messages done")).toHaveLength(2);
  });

  it("counts the message just sent as done", async () => {
    people = [person("Asha", { current_step_order: 0 }), person("Bina", { current_step_order: 1 })];
    show();
    expect(await screen.findByText("Welcome, not started")).toBeInTheDocument();
    expect(screen.getByText("Welcome, 1 of 3 messages done")).toBeInTheDocument();
  });

  it("gives the menu to an admin or the person the lead belongs to, never for finished or removed", async () => {
    people = [person("Asha"), person("Bina", { status: "completed" }), person("Chet", { status: "unenrolled" })];
    show(false, "me");
    await screen.findByText("Asha Rai");
    expect(screen.getAllByRole("button", { name: /More choices for/ })).toHaveLength(1);
    cleanup();
    show(false, "someone-else");
    await screen.findByText("Asha Rai");
    expect(screen.queryByRole("button", { name: /More choices for/ })).toBeNull();
  });

  it("asks before starting again for someone who replied, and before removing", async () => {
    people = [person("Asha", { status: "paused", stop_reason: "replied" })];
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    await screen.findByText("They replied. Start the messages again?");
    expect(patches).toEqual([]);
    await answerConfirm("confirm", /Start again/);
    await waitFor(() => expect(patches).toEqual(['{"action":"resume"}']));
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await screen.findByText("Remove Asha Rai?");
    await answerConfirm("cancel");
    expect(patches).toHaveLength(1);
  });

  it("offers Try again when the list can't be read", async () => {
    answer = () => ({ ok: false, body: {} });
    show();
    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});

describe("the page", () => {
  const SUMMARY = { toSend: 3, late: 1, edgexDue: 0, edgexLate: 0, failed: 0, replied: 2, people: { all: 1, active: 1, replied: 2, paused: 0, finished: 0 } };
  const page = (role: "admin" | "viewer" = "admin") =>
    render(<OutreachCockpit role={role} currentUserId="me" industryId="education_consultancy" timeZone="Asia/Kathmandu" />);
  const bySummary = (data: unknown) => (u: string) => (u.includes("/summary") ? { ok: !!data, body: { data } } : { ok: true, body: { data: people, meta: { total: 1 } } });

  it("shows the two numbers; Replied opens People filtered to replies", async () => {
    answer = bySummary(SUMMARY);
    page();
    fireEvent.click(await screen.findByRole("button", { name: /Replied\s*2/ }));
    await waitFor(() => expect(urls.some((u) => u.includes("enrollments?channel=email&view=replied"))).toBe(true));
  });

  it("hides the numbers, and keeps the lists, when they can't be read", async () => {
    answer = bySummary(null);
    page();
    await waitFor(() => expect(screen.queryByText("To send now")).toBeNull());
    expect(screen.getByText("to send email")).toBeInTheDocument();
  });

  it("only owner and admin get New message plan", async () => {
    answer = bySummary(SUMMARY);
    page("viewer");
    await screen.findByText("1 is late");
    expect(screen.queryByRole("button", { name: /New message plan/ })).toBeNull();
    cleanup();
    page("admin");
    fireEvent.click(screen.getByRole("button", { name: /New message plan/ }));
    expect(await screen.findByText("creating")).toBeInTheDocument();
  });

  it("ignores a late answer for the other channel", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      const sms = String(url).includes("channel=sms");
      if (!sms) await held;
      return { ok: true, json: async () => ({ data: { ...SUMMARY, toSend: sms ? 7 : 999 } }) } as Response;
    }) as typeof fetch;
    page();
    fireEvent.click(screen.getByRole("radio", { name: "SMS" }));
    await screen.findByRole("button", { name: /To send now\s*7/ });
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText("999")).toBeNull();
  });
});
