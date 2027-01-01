// Reads an .xlsx off the page's thread, so a heavy or broken file cannot freeze the page (read-file.ts stops it).
import readXlsxFile from "read-excel-file/web-worker";

self.onmessage = async (event: MessageEvent<Blob>) => {
  try {
    // Numbers stay as written: a phone or an id must not become a float.
    const sheets = await readXlsxFile(event.data, { parseNumber: (s: string) => s });
    self.postMessage({ rows: sheets[0]?.data ?? [], moreSheets: sheets.length > 1 });
  } catch {
    self.postMessage({ failed: true });
  }
};
