// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConsentManager } from "./consent-manager";
import { answerConfirm, makeFetch } from "@/components/ui/confirm-test-utils";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), usePathname: () => "/x", useSearchParams: () => new URLSearchParams() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("ConsentManager replace-text pop-up (EDGEX-200)", () => {
  it("Cancel keeps the current text; Confirm replaces it with the default template", async () => {
    const tpl = { id: "c1", title: "Consent", body: "My own consent text", version: 1, require_drawn_signature: false, link_expiry_days: 7, is_active: true };
    vi.stubGlobal("fetch", makeFetch([], { "/consent-template": { data: tpl } }));
    render(<ConsentManager />);
    const area = (await screen.findByDisplayValue("My own consent text")) as HTMLTextAreaElement;
    fireEvent.click(screen.getByText("Insert default template"));
    await answerConfirm("cancel");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(area.value).toBe("My own consent text");
    fireEvent.click(screen.getByText("Insert default template"));
    await answerConfirm("confirm", /^Replace/);
    await waitFor(() => expect(area.value).not.toBe("My own consent text"));
  });
});
