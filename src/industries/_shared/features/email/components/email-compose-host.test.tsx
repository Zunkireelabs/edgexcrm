// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { act } from "react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
vi.mock("next/dynamic", () => ({ default: () => (p: Record<string, unknown>) => (p.open ? <div data-testid="dialog" data-to={String(p.defaultTo)} data-lead={String(p.leadId)} data-first={String(p.leadFirstName)} /> : null) }));

import { EmailComposeHost } from "./email-compose-host";
import { composeOrMailto, resetCanSendCache } from "../lib/compose-bus";

const ok = (data: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve({ data }) } as Response);
const stubFetch = (company: unknown, inboxes: unknown) =>
  vi.stubGlobal("fetch", vi.fn((u: string) => (String(u).includes("company-sender") ? ok(company) : ok(inboxes))));

describe("EmailComposeHost (EDGEX-238)", () => {
  const original = window.location;
  beforeEach(() => {
    resetCanSendCache();
    Object.defineProperty(window, "location", { configurable: true, value: { href: "http://localhost/" } });
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); Object.defineProperty(window, "location", { configurable: true, value: original }); });

  const click = () => act(async () => { await composeOrMailto({ to: "sita@x.com", leadId: "L1", firstName: "Sita", lastName: "S" }); });

  it("education + a sender: opens the pop-up with the student pre-filled, page does not navigate", async () => {
    stubFetch({ email: "hello@a.com" }, []);
    render(<EmailComposeHost industryId="education_consultancy" currentUserId="u1" enabled />);
    await click();
    const d = await screen.findByTestId("dialog");
    expect(d.dataset.to).toBe("sita@x.com");
    expect(d.dataset.lead).toBe("L1");
    expect(d.dataset.first).toBe("Sita");
    expect(window.location.href).toBe("http://localhost/");
  });
  it("education but nothing can send in-app: mailto kept", async () => {
    stubFetch(null, []);
    render(<EmailComposeHost industryId="education_consultancy" currentUserId="u1" enabled />);
    await click();
    expect(screen.queryByTestId("dialog")).toBeNull();
    expect(window.location.href).toBe("mailto:sita@x.com");
  });
  it("non-education tenant: unchanged (mailto), and no sender lookup is made", async () => {
    stubFetch({ email: "hello@a.com" }, [{ id: "1" }]);
    render(<EmailComposeHost industryId="it_agency" currentUserId="u1" enabled />);
    await click();
    expect(screen.queryByTestId("dialog")).toBeNull();
    expect(window.location.href).toBe("mailto:sita@x.com");
    expect((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);
  });
  it("email feature off: mailto", async () => {
    stubFetch({ email: "hello@a.com" }, []);
    render(<EmailComposeHost industryId="education_consultancy" currentUserId="u1" enabled={false} />);
    await click();
    await waitFor(() => expect(window.location.href).toBe("mailto:sita@x.com"));
  });
});
