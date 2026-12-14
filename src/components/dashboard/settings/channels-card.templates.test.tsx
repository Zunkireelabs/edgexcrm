// @vitest-environment jsdom
//
// EDGEX-273: the WhatsApp "Templates" button is for admins only (the API also returns 403), and only on WhatsApp rows.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));

import { ChannelsCard } from "./channels-card";

const channel = (id: string, provider: string) => ({
  id, provider, external_account_id: "555", display_name: `${provider} line`, status: "active", access_token_set: true,
  updated_at: "2026-12-01T00:00:00Z", created_at: "2026-12-01T00:00:00Z", waba_id: "777", health: null,
});

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ data: [channel("ch1", "whatsapp"), channel("ch2", "chatwoot")] }) })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ChannelsCard — Templates button", () => {
  it("admins see it once, on the WhatsApp row only", async () => {
    render(<ChannelsCard isAdmin />);
    await screen.findByText("whatsapp line");
    expect(screen.getAllByRole("button", { name: "Templates" })).toHaveLength(1);
  });

  it("non-admins never see it", async () => {
    render(<ChannelsCard />);
    await screen.findByText("whatsapp line");
    expect(screen.queryByRole("button", { name: "Templates" })).toBeNull();
  });
});
