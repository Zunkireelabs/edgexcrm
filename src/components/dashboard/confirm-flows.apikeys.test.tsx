// @vitest-environment jsdom
import { afterEach, describe, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { ApiKeysManager } from "./api-keys-manager";
import { expectCancelThenConfirm, makeFetch, openConfirmFromRow } from "@/components/ui/confirm-test-utils";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), usePathname: () => "/x", useSearchParams: () => new URLSearchParams() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("ApiKeysManager revoke pop-up (EDGEX-200)", () => {
  it("Cancel does not revoke; Confirm revokes once", async () => {
    const key = { id: "k1", name: "Zapier key", permissions: ["leads:read"], created_at: "2026-01-01T00:00:00Z", last_used_at: null, key_prefix: "crm_live_abc", status: "active", permissions_detail: { category: "integration" } };
    const fetchMock = makeFetch([key]);
    vi.stubGlobal("fetch", fetchMock);
    render(<ApiKeysManager tenantId="t1" initialKeys={[key] as never} category="integration" forms={[]} />);
    await expectCancelThenConfirm({ open: () => openConfirmFromRow("Zapier key"), fetchMock, urlPart: "/api/v1/settings/api-keys/k1" });
  });
});
