// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { composeOrMailto, registerComposeHandler, canSendInApp, resetCanSendCache } from "./compose-bus";

const json = (data: unknown, ok = true) => Promise.resolve({ ok, json: () => Promise.resolve({ data }) } as Response);

describe("composeOrMailto (EDGEX-238)", () => {
  const original = window.location;
  beforeEach(() => {
    Object.defineProperty(window, "location", { configurable: true, value: { href: "http://localhost/" } });
  });
  afterEach(() => {
    registerComposeHandler(null);
    Object.defineProperty(window, "location", { configurable: true, value: original });
  });

  it("opens the pop-up and does NOT change the page when the host handles it", async () => {
    const h = vi.fn().mockResolvedValue(true);
    registerComposeHandler(h);
    await composeOrMailto({ to: "sita@x.com", leadId: "l1", firstName: "Sita", lastName: "S" });
    expect(h).toHaveBeenCalledWith({ to: "sita@x.com", leadId: "l1", firstName: "Sita", lastName: "S" });
    expect(window.location.href).toBe("http://localhost/");
  });
  it("keeps mailto: when the host declines (non-education, or nothing can send in-app)", async () => {
    registerComposeHandler(vi.fn().mockResolvedValue(false));
    await composeOrMailto({ to: "sita@x.com" });
    expect(window.location.href).toBe("mailto:sita@x.com");
  });
  it("keeps mailto: when no host is mounted or the host throws", async () => {
    await composeOrMailto({ to: "a@x.com" });
    expect(window.location.href).toBe("mailto:a@x.com");
    registerComposeHandler(vi.fn().mockRejectedValue(new Error("x")));
    await composeOrMailto({ to: "b@x.com" });
    expect(window.location.href).toBe("mailto:b@x.com");
  });
  it("does nothing without an address", async () => {
    await composeOrMailto({ to: "" });
    expect(window.location.href).toBe("http://localhost/");
  });
});

describe("canSendInApp", () => {
  beforeEach(() => resetCanSendCache());
  const f = (company: unknown, inboxes: unknown) => vi.fn((u: string) => (u.includes("company-sender") ? json(company) : json(inboxes))) as unknown as typeof fetch;
  it("true with a company sender, or with a connected mailbox", async () => {
    expect(await canSendInApp(f({ email: "a@b.c" }, []))).toBe(true);
    resetCanSendCache();
    expect(await canSendInApp(f(null, [{ id: "1" }]))).toBe(true);
  });
  it("false with neither, or when both requests fail", async () => {
    expect(await canSendInApp(f(null, []))).toBe(false);
    resetCanSendCache();
    expect(await canSendInApp((() => Promise.reject(new Error("net"))) as unknown as typeof fetch)).toBe(false);
  });
  it("is cached for a minute", async () => {
    const fetcher = f({ email: "a@b.c" }, []);
    let t = 0;
    await canSendInApp(fetcher, () => t);
    await canSendInApp(fetcher, () => (t += 30_000));
    expect((fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(2); // one round (2 requests)
    await canSendInApp(fetcher, () => (t += 40_000));
    expect((fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(4);
  });
});
