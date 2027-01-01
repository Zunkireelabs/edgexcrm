import { describe, expect, it } from "vitest";
import examples from "libphonenumber-js/examples.mobile.json";
import { getCountries, getCountryCallingCode, getExampleNumber } from "libphonenumber-js";
import { COUNTRY_CODES } from "@/lib/country-codes";
import { checkRow } from "./validate-row";

// A file often writes the code without "+". For every country we know, that must not put the code in twice.
describe("code + local number without a plus", () => {
  it("is read once for every country in COUNTRY_CODES", () => {
    const wrong: string[] = [];
    let tried = 0;
    for (const country of COUNTRY_CODES) {
      const code = country.dialCode.slice(1);
      for (const iso of getCountries().filter((c) => getCountryCallingCode(c) === code)) {
        const example = getExampleNumber(iso, examples);
        if (!example) continue;
        tried++;
        const got = checkRow({ first_name: "A", country: country.label, phone: `${code}${example.nationalNumber}` }).mapped.phone;
        const want = `+${code}-${example.nationalNumber}`;
        // Gabon writes a 0 that also works without it: the same number either way.
        if (got !== want && !(iso === "GA" && got === want.replace("-0", "-"))) wrong.push(`${country.label} (${iso}): ${got ?? "refused"}, expected ${want}`);
      }
    }
    expect(tried).toBeGreaterThan(190);
    expect(wrong).toEqual([]);
  });

  it("leaves a local number as it is for every country", () => {
    const wrong: string[] = [];
    for (const country of COUNTRY_CODES) {
      const code = country.dialCode.slice(1);
      for (const iso of getCountries().filter((c) => getCountryCallingCode(c) === code)) {
        const example = getExampleNumber(iso, examples);
        if (!example) continue;
        const got = checkRow({ first_name: "A", country: country.label, phone: example.nationalNumber }).mapped.phone;
        const digits = got?.replace(/\D/g, "");
        if (digits !== `${code}${example.nationalNumber}` && !(iso === "GA" && digits)) wrong.push(`${country.label} (${iso}): ${got ?? "refused"} from ${example.nationalNumber}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
