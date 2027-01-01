// What a column of the file can be saved as. Shared by the page (column step) and the server (row check).
export const IMPORT_FIELDS = ["first_name", "last_name", "email", "phone", "city", "country", "destination", "notes"] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];
export type ImportValues = Partial<Record<ImportField, string>>;

export const FIELD_LABELS: Record<ImportField, string> = {
  first_name: "First name", last_name: "Last name", email: "Email", phone: "Phone",
  city: "City", country: "Country", destination: "Destination", notes: "Notes",
};

/** The default Source of an imported lead; the rest of the list is the tenant's own (lead_source_options). */
export const IMPORT_SOURCE = "import";

export const MAX_IMPORT_ROWS = 15_000;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
