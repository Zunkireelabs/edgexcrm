import { FEATURES, INDUSTRIES } from "../../../_registry";
import type { FeatureMeta } from "../../../_types";

/** Ready-made email templates + designs in the New email pop-up (no sidebar item: it lives inside the compose dialog). */
export const emailTemplatesMeta: FeatureMeta = {
  id: FEATURES.EMAIL_TEMPLATES,
  industries: [INDUSTRIES.EDUCATION_CONSULTANCY],
};
