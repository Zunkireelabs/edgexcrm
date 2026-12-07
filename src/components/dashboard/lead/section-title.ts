/**
 * The lead page's heading styles — one source of truth, so a title never has to be re-styled
 * per card (and can't quietly drift, which is how the page ended up with three looks).
 *
 * SECTION_TITLE_CLASS — the title of a top-level section or card (left column sections and
 *   right column cards alike). Sentence case, 14px medium grey (the shared SectionHeading look, EDGEX-201).
 * SUBHEADING_CLASS — a heading one level down, inside a section (e.g. "Academic Qualification").
 *
 * Group titles ("Personal Information", Title Case) and box titles ("Basic Details") in the
 * center Student Details card are separate levels with their own styles.
 */
export const SECTION_TITLE_CLASS = "text-[14px] font-medium leading-5 text-black/[.63]";
export const SUBHEADING_CLASS = "text-[14px] font-medium leading-5 text-black/[.63]";
