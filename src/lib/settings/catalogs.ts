/**
 * Catalog helpers shared between settings/page.tsx and the bootstrap API route.
 * Extracted so PositionsManager nav-permission checkboxes always use the same
 * key set — if this diverged, RBAC permissions would silently break.
 */

import { getIndustrySidebarItems } from "@/industries/_loader";

export interface NavCatalogItem {
  key: string;
  label: string;
}

export interface WidgetCatalogItem {
  key: string;
  label: string;
}

const UNIVERSAL_NAV: NavCatalogItem[] = [
  { key: "/dashboard", label: "Dashboard" },
  { key: "/leads", label: "All Leads" },
  { key: "/pipeline", label: "Pipeline" },
  { key: "/knowledge-bases", label: "Knowledge Bases" },
  { key: "/team", label: "Team" },
  { key: "/leave", label: "Leave" },
  { key: "/attendance", label: "Attendance" },
  { key: "/settings", label: "Settings" },
];

export const WIDGET_CATALOG: WidgetCatalogItem[] = [
  { key: "stats", label: "Stats cards" },
  { key: "leads-by-stage", label: "Leads by stage" },
  { key: "leads-by-source", label: "Leads by source" },
  { key: "leads-by-counselor", label: "Leads by assignee" },
  { key: "utm", label: "UTM attribution" },
];

export function buildNavCatalog(industryId: string | null | undefined): NavCatalogItem[] {
  const industryNav = getIndustrySidebarItems(industryId, "owner").flatMap((entry) => {
    if ("children" in entry) {
      return entry.children.map((child) => ({ key: child.href, label: child.label }));
    }
    return [{ key: entry.href, label: entry.label }];
  });
  // EDGEX-216: education has no Pipeline page, so it is left out here. EDGEX-306 adds the key back below under its own label,
  // because GET /api/v1/pipelines (Forms, Move to pipeline) still checks it.
  const universal = industryId === "education_consultancy" ? UNIVERSAL_NAV.filter((i) => i.key !== "/pipeline") : UNIVERSAL_NAV;
  const all = [...universal, ...industryNav];
  // EDGEX-306: pages the menu and routes check but the editor didn't offer, so leaving "All modules" lost them for good.
  const extra: NavCatalogItem[] = [
    { key: "/inbox", label: "Inbox" },
    { key: "/leads-organise", label: "New Leads and Organize" },
    ...(industryId === "education_consultancy"
      ? [
          { key: "/contacts", label: "Contacts" },
          // No Pipeline page in education, but Forms and "Move to pipeline" read GET /api/v1/pipelines, which needs this key.
          { key: "/pipeline", label: "Pipelines (Forms, Move to pipeline)" },
        ]
      : []),
  ];
  return [...all, ...extra.filter((e) => !all.some((i) => i.key === e.key))];
}
