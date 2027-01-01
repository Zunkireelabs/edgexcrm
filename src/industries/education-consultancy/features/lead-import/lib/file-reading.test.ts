import { describe, expect, it } from "vitest";
import { readSheet } from "read-excel-file/universal";
import { zipSync, strToU8 } from "fflate";
import { csvCell, parseCsv } from "./csv";
import { csvTable, toTable, wholeNumber } from "./sheet";
import { guessColumns, hasNeededColumns } from "./columns";
import { MAX_IMPORT_ROWS } from "./fields";

describe("parseCsv", () => {
  it("reads quoted commas, doubled quotes, line breaks in cells and a UTF-8 BOM", () => {
    expect(parseCsv('\uFEFFName,Notes\r\n"Test, Person","said ""hi""\nthen left"\nअनिता,0098\n')).toEqual([
      ["Name", "Notes"],
      ["Test, Person", 'said "hi"\nthen left'],
      ["अनिता", "0098"],
    ]);
  });
  it("accepts a semicolon file and a last line without a line break", () => {
    expect(parseCsv("Name;Phone\nAsha;+9779800000001")).toEqual([["Name", "Phone"], ["Asha", "+9779800000001"]]);
  });
});

describe("toTable", () => {
  it("drops empty rows, keeps the spreadsheet's row numbers and leading zeros", () => {
    const t = toTable([["Name", "Phone", ""], [], ["Asha", "0984", ""], ["", "", ""], ["Bina", "9.81E+09", ""]]);
    expect(t.headers).toEqual(["Name", "Phone"]);
    expect(t.rows).toEqual([
      { rowNumber: 3, cells: ["Asha", "0984"] },
      { rowNumber: 5, cells: ["Bina", "9.81E+09"] },
    ]);
  });
  it("refuses a CSV whose letters did not survive", () => {
    expect(() => csvTable("Name\nJos\uFFFD")).toThrow("CSV UTF-8");
    expect(csvTable("Name\nJosé").rows[0].cells).toEqual(["José"]);
  });
  it("refuses an empty file and too many rows", () => {
    expect(() => toTable([])).toThrow("empty");
    expect(() => toTable([["Name"]])).toThrow("no rows");
    expect(() => toTable([["Name"], ...Array.from({ length: MAX_IMPORT_ROWS + 1 }, () => ["a"])])).toThrow("The most is");
  });
});

describe("reading .xlsx", () => {
  // The smallest real workbook: one sheet, a text phone with a leading zero and a long number.
  const xml = (s: string) => strToU8(`<?xml version="1.0" encoding="UTF-8"?>${s}`);
  const book = zipSync({
    "[Content_Types].xml": xml('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    "xl/workbook.xml": xml('<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": xml('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"/></Relationships>'),
    "xl/worksheets/sheet1.xml": xml(
      '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c><c r="B1" t="inlineStr"><is><t>Phone</t></is></c></row>' +
        '<row r="2"><c r="A2" t="inlineStr"><is><t>Asha</t></is></c><c r="B2" t="inlineStr"><is><t>0980000001</t></is></c></row>' +
        '<row r="3"><c r="A3" t="inlineStr"><is><t>Bina</t></is></c><c r="B3"><v>9779800000002123456</v></c></row></sheetData></worksheet>',
    ),
  });

  it("keeps numbers as written", async () => {
    expect(["9.800000001E9", "9.779800000002123456E18", "0980"].map(wholeNumber)).toEqual(["9800000001", "9.779800000002123456E18", "0980"]);
    const rows = await readSheet(new Blob([book as BlobPart]), { parseNumber: wholeNumber });
    expect(toTable(rows).rows.map((r) => r.cells)).toEqual([["Asha", "0980000001"], ["Bina", "9779800000002123456"]]);
  });
});

describe("guessColumns", () => {
  it("knows the usual names and leaves the rest out", () => {
    expect(guessColumns(["FIRSTNAME", "Surname", "E-Mail", "Mobile No", "Town", "Blood group"])).toEqual([
      "first_name", "last_name", "email", "phone", "city", null,
    ]);
  });
  it("uses a field once, except notes", () => {
    expect(guessColumns(["Phone", "SMS", "Remarks", "Comments"])).toEqual(["phone", null, "notes", "notes"]);
  });
  it("needs a name and a phone or email", () => {
    expect(hasNeededColumns(["first_name", null, "phone"])).toBe(true);
    expect(hasNeededColumns(["first_name", "notes"])).toBe(false);
    expect(hasNeededColumns(["email", "phone"])).toBe(false);
  });
});

describe("csvCell", () => {
  it("stops a cell being read as a formula, and quotes when needed", () => {
    expect(["=1+1", "+977-98", "-x", "@a", "a,b", 'say "hi"', "plain"].map(csvCell)).toEqual([
      "'=1+1", "'+977-98", "'-x", "'@a", '"a,b"', '"say ""hi"""', "plain",
    ]);
  });
});
