export interface StageList {
  id: string;
  slug: string;
  pipeline_id: string | null;
  is_archive: boolean | null;
  is_staging: boolean | null;
  is_intake: boolean | null;
}

/**
 * Stages an imported lead may go to. Not the archive or the staging lists — except the intake list ("New Leads"), where
 * every new lead goes. Not Prospects: that needs the student's qualification, which a file does not carry.
 */
export function canImportInto(list: StageList): boolean {
  return !list.is_archive && (!list.is_staging || !!list.is_intake) && list.slug !== "prospects";
}
