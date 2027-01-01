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

/** "+977-98…" when the digits after "+" make a real number, else null. */
function asPhone(withCode: string): string | null {
  const full = normalizePhoneForStorage(withCode)?.replace(/^\+1-1(?=\d{10}$)/, "+1-"); // "12025550123": the validator accepts the code twice
  if (!full) return null;
  // The 0 people write before a number is dropped, except where it is part of the number (Italy, Benin, Ivory Coast…).
  const noZero = full.replace(/^(\+(?!39)\d+-)0+/, "$1");
  return [noZero, full].find((phone) => isValidPhoneForCountry(phone)) ?? null;
}

/** The stored form, or the reason it is not a phone number. A number without "+" uses the row's country, else Nepal. */
function readPhone(raw: string, country: string | undefined): { phone: string } | { problem: string } {
  const bad = { problem: "Phone number is not valid" };
  if (/^\d+(\.\d+)?e\+?\d+$/i.test(raw)) {
    return { problem: "Excel shortened this number. Format the column as text and save again" };
  }
  if (!/^[+\d\s().-]+$/.test(raw)) return bad;
  const digits = raw.replace(/[\s().-]/g, "").replace(/^00/, "+");
  if (digits.startsWith("+")) {
    const phone = asPhone(digits);
    return phone ? { phone } : bad;
  }
  const code = country ? dialCodeOf(country) : DEFAULT_DIAL_CODE;
  if (!code) return { problem: "EdgeX does not know this country, so the phone code is unclear" };
  // A number that starts with the code ("977980…") carries it already, even where the longer reading also passes.
  // One that starts with 0 is local.
  const cc = code.slice(1);
  const carried = digits.startsWith(cc) ? asPhone(`${code}-${digits.slice(cc.length)}`) : null;
  const phone = carried ?? asPhone(`${code}-${digits}`);
  return phone ? { phone } : bad;
}

export function checkRow(input: Record<string, unknown>): CheckedRow {
  const mapped: ImportValues = {};
  for (const field of IMPORT_FIELDS) {
    // The apostrophe our own "rows not added" download puts before = + - @ comes off again.
    const value = typeof input[field] === "string" ? (input[field] as string).replace(/\u0000/g, "").trim().replace(/^'(?=[=+\-@])/, "") : "";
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
