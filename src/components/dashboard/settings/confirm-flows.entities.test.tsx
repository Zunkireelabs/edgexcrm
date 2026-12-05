// @vitest-environment jsdom
import { afterEach, describe, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { IndustryEntitiesManager } from "./industry-entities-manager";
import { expectCancelThenConfirm, fakeRow, makeFetch, openConfirmFromRow } from "@/components/ui/confirm-test-utils";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("IndustryEntitiesManager delete pop-up (EDGEX-200)", () => {
  it("Cancel does not call the API; Confirm calls it once", async () => {
    const entity = fakeRow({ id: "e1", name: "Kathmandu office", tenant_id: "t", metadata: {}, position: 0 });
    const industry = { id: "education_consultancy", name: "Education", description: null, entity_type_label: "Offices", entity_type_singular: "Office", icon: null, default_pipeline_stages: [], created_at: "" };
    const fetchMock = makeFetch([entity]);
    vi.stubGlobal("fetch", fetchMock);
    render(<IndustryEntitiesManager industry={industry as never} initialEntities={[entity] as never} />);
    await expectCancelThenConfirm({ open: () => openConfirmFromRow("Kathmandu office"), fetchMock, urlPart: "/api/v1/entities/e1" });
  });
});
