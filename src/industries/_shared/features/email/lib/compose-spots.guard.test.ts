import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

// EDGEX-238: every "Email" button / email address goes through composeOrMailto (the pop-up, with mailto as the fallback).
// A spot that assigns window.location to mailto: itself would bypass the pop-up again.
const SPOTS = [
  "src/industries/education-consultancy/features/application-tracking/pages/application-detail.tsx",
  "src/industries/education-consultancy/features/record-preview/record-preview.tsx",
  "src/components/dashboard/lead-preview-panel.tsx",
  "src/components/dashboard/leads/table/v2-columns.tsx",
  "src/components/pipeline/LeadCard.tsx",
  "src/components/dashboard/lead/contact-card.tsx",
  "src/components/dashboard/lead-detail.tsx",
];

describe("every Email spot uses the one opener", () => {
  for (const f of SPOTS) {
    it(f.split("/").pop()!, () => {
      const src = readFileSync(f, "utf8");
      expect(src).toContain("composeOrMailto(");
      expect(src).not.toMatch(/window\.location\.href\s*=\s*`mailto:/);
    });
  }
});
