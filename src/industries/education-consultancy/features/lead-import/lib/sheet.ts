import { MAX_IMPORT_ROWS } from "./fields";

export interface FileTable {
  headers: string[];
  /** rowNumber is the row as the person sees it in their spreadsheet (the header is row 1). */
  rows: { rowNumber: number; cells: string[] }[];
  /** The file has further sheets, which are not read. */
  moreSheets: boolean;
}

export class ImportFileError extends Error {}

function text(cell: unknown): string {
  if (cell === null || cell === undefined) return "";
  if (cell instanceof Date) return cell.toISOString().slice(0, 10);
  const s = String(cell).trim();
  // Excel stores a long number such as a phone as 9.8E+9.
  return /^\d+(\.\d+)?e\+?\d+$/i.test(s) ? Number(s).toFixed(0) : s;
}

/** First row = column names; empty rows are dropped. */
export function toTable(raw: readonly (readonly unknown[])[], moreSheets = false): FileTable {
  const cells = raw.map((r) => r.map(text));
  const first = cells.findIndex((r) => r.some(Boolean));
  if (first < 0) throw new ImportFileError("This file is empty.");
  const width = cells[first].reduce((last, c, i) => (c ? i + 1 : last), 0);
  const headers = Array.from({ length: width }, (_, i) => cells[first][i] || `Column ${i + 1}`);
  const rows = cells
    .map((r, i) => ({ rowNumber: i + 1, cells: headers.map((_, c) => r[c] ?? "") }))
    .slice(first + 1)
    .filter((r) => r.cells.some(Boolean));
  if (!rows.length) throw new ImportFileError("This file has column names but no rows.");
  if (rows.length > MAX_IMPORT_ROWS) {
    throw new ImportFileError(`This file has ${rows.length.toLocaleString("en-US")} rows. The most is ${MAX_IMPORT_ROWS.toLocaleString("en-US")}.`);
  }
  return { headers, rows, moreSheets };
}
