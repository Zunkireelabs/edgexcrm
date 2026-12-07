// What the Leads page hands LeadsTable so its Board view can render inside the page frame (EDGEX-216).
// Present only on the v2 toolbar path, for a normal (not archive/trash) list that has a pipeline, or a funnel.
import type { LeadList, PipelineStage, PipelineWithCounts } from "@/types/database";

export type LeadsBoardConfig =
  | {
      /** Columns = the list's own pipeline statuses. */
      kind: "list";
      listSlug: string;
      pipeline: PipelineWithCounts;
      stages: PipelineStage[];
      restrictToSelf: boolean;
    }
  | {
      /** Columns = the funnel's lists (a lead moves between lists). */
      kind: "funnel";
      lists: (Pick<LeadList, "id" | "name" | "slug" | "color"> & { is_staging?: boolean })[];
      restrictToSelf: boolean;
      bypassQualification: boolean;
    };
