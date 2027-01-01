// One file row, checked on the server: cleaned values, the keys the database compares people by, and the mistake if any.
import { COUNTRY_CODES, DEFAULT_DIAL_CODE } from "@/lib/country-codes";
import { isValidPhoneForCountry, normalizePhoneForStorage } from "@/lib/phone-utils";
import { normalizeEmail } from "@/lib/leads/dedup";
import { isEmail } from "@/lib/api/validation";
import { IMPORT_FIELDS, type ImportValues } from "../lib/fields";

const MAX_CELL = 255;
const MAX_NOTES = 5000;

export interface CheckedRow {
  mapped: ImportValues;
  email_key: string | null;
  phone_key: string | null;
  name_key: string;
  problem: string | null;
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

function dialCodeOf(country: string): string | null {
  return COUNTRY_CODES.find((c) => plain(c.label) === plain(country) || plain(c.value) === plain(country))?.dialCode ?? null;
}

/** The stored form "+977-98…", or the reason it is not a phone number. A number without a code uses the row's country. */
function readPhone(raw: string, country: string | undefined): { phone: string } | { problem: string } {
  const bad = { problem: "Phone number is not valid" };
  if (!/^[+\d\s().-]+$/.test(raw)) return bad;
  let digits = raw.replace(/[\s().-]/g, "").replace(/^00/, "+");
  if (!digits.startsWith("+")) {
    const code = country ? dialCodeOf(country) : DEFAULT_DIAL_CODE;
    if (!code) return { problem: "EdgeX does not know this country, so the phone code is unclear" };
    digits = `${code}-${digits}`;
  }
  const phone = normalizePhoneForStorage(digits);
  return phone && isValidPhoneForCountry(phone) ? { phone } : bad;
}

export function checkRow(input: Record<string, unknown>): CheckedRow {
  const mapped: ImportValues = {};
  for (const field of IMPORT_FIELDS) {
    const value = typeof input[field] === "string" ? (input[field] as string).replace(/\u0000/g, "").trim() : "";
    if (value) mapped[field] = value.slice(0, field === "notes" ? MAX_NOTES : MAX_CELL);
  }
  const name_key = [mapped.first_name, mapped.last_name].filter(Boolean).join(" ").toLowerCase().replace(/\s+/g, " ").trim();
  const email = normalizeEmail(mapped.email);
  if (email) mapped.email = email;

  let problem: string | null = null;
  let phone_key: string | null = null;
  if (!name_key) problem = "No name";
  else if (!email && !mapped.phone) problem = "No phone and no email";
  else if (email && isEmail()(email)) problem = "Email is not valid";
  else if (mapped.phone) {
    const read = readPhone(mapped.phone, mapped.country);
    if ("problem" in read) problem = read.problem;
    else {
      mapped.phone = read.phone;
      // Last 10 digits of the whole number, the same cut the database makes on saved phones.
      phone_key = read.phone.replace(/\D/g, "").slice(-10) || null;
    }
  }
  // A bad row is never compared.
  return { mapped, name_key, email_key: problem ? null : email, phone_key, problem };
}
