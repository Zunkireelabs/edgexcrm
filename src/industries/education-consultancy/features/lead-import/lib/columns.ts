import type { ImportField } from "./fields";

// Column names people use, without spaces or punctuation. Anything not listed is "Leave it out".
const KNOWN: Record<ImportField, string[]> = {
  first_name: ["firstname", "fname", "givenname", "name", "fullname", "studentname"],
  last_name: ["lastname", "lname", "surname", "familyname"],
  email: ["email", "mail", "emailaddress", "emailid"],
  phone: ["phone", "mobile", "mobileno", "mobilenumber", "phoneno", "phonenumber", "contact", "contactno", "contactnumber", "sms", "whatsapp", "whatsappno", "whatsappnumber"],
  city: ["city", "town", "citytown"],
  country: ["country"],
  destination: ["destination", "studydestination", "destinationcountry", "preferredcountry", "interestedcountry"],
  notes: ["notes", "note", "remarks", "remark", "comments", "comment"],
};

/** One entry per column: the field it is saved as, or null for "Leave it out". Only Notes can be used twice. */
export function guessColumns(headers: string[]): (ImportField | null)[] {
  const used = new Set<ImportField>();
  return headers.map((header) => {
    const key = header.toLowerCase().replace(/[^a-z0-9]/g, "");
    const field = (Object.keys(KNOWN) as ImportField[]).find((f) => KNOWN[f].includes(key)) ?? null;
    if (!field || (field !== "notes" && used.has(field))) return null;
    used.add(field);
    return field;
  });
}

/** A name, and a phone or an email. */
export function hasNeededColumns(chosen: (ImportField | null)[]): boolean {
  return (chosen.includes("first_name") || chosen.includes("last_name")) && (chosen.includes("phone") || chosen.includes("email"));
}
