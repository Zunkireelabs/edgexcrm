// @vitest-environment jsdom

// EDGEX-211 (A10): the lead page's back link says where the user came from: a lead opened from Contacts reads "Contacts".

import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { renderHook, cleanup, waitFor } from "@testing-library/react";
import { useLeadBackDestination } from "./use-lead-back-destination";
import { PREVIOUS_PAGE_KEY } from "./use-track-previous-page";
import { labelForPath } from "@/lib/leads/back-navigation";

beforeEach(() => sessionStorage.clear());
afterEach(cleanup);

describe("useLeadBackDestination", () => {
  it("a lead opened from Contacts: back goes to /contacts and says Contacts", async () => {
    sessionStorage.setItem(PREVIOUS_PAGE_KEY, "/contacts");
    const { result } = renderHook(() => useLeadBackDestination());
    await waitFor(() => expect(result.current).toEqual({ href: "/contacts", label: "Contacts" }));
  });
  it("keeps the filters of the page it came from", async () => {
    sessionStorage.setItem(PREVIOUS_PAGE_KEY, "/applications?tab=mine");
    const { result } = renderHook(() => useLeadBackDestination());
    await waitFor(() => expect(result.current).toEqual({ href: "/applications?tab=mine", label: "Uni applications" }));
  });
  it("nothing recorded: All Leads", () => {
    const { result } = renderHook(() => useLeadBackDestination());
    expect(result.current).toEqual({ href: "/leads", label: "All Leads" });
  });
  it("labels the pages people open leads from", () => {
    expect(labelForPath("/contacts")).toBe("Contacts");
    expect(labelForPath("/applications")).toBe("Uni applications");
  });
});
