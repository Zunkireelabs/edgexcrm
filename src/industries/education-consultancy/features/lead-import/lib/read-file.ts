// Browser only. Reads the chosen file into a table; nothing is uploaded here.
import { parseCsv } from "./csv";
import { MAX_FILE_BYTES } from "./fields";
import { ImportFileError, toTable, type FileTable } from "./sheet";

const READ_TIMEOUT_MS = 30_000;
const UNREADABLE = "This file could not be read. Save it again as .xlsx or .csv and try once more.";

function readXlsx(file: Blob): Promise<FileTable> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./xlsx.worker.ts", import.meta.url));
    const finish = (run: () => void) => {
      clearTimeout(timer);
      worker.terminate();
      run();
    };
    const fail = () => finish(() => reject(new ImportFileError(UNREADABLE)));
    const timer = setTimeout(fail, READ_TIMEOUT_MS);
    worker.onerror = fail;
    worker.onmessage = (e: MessageEvent<{ rows?: unknown[][]; moreSheets?: boolean; failed?: boolean }>) => {
      if (e.data.failed || !e.data.rows) return fail();
      finish(() => {
        try {
          resolve(toTable(e.data.rows!, e.data.moreSheets));
        } catch (err) {
          reject(err);
        }
      });
    };
    worker.postMessage(file);
  });
}

export async function readImportFile(file: File): Promise<FileTable> {
  if (file.size > MAX_FILE_BYTES) throw new ImportFileError("This file is larger than 10 MB. Split it into smaller files.");
  const name = file.name.toLowerCase();
  if (name.endsWith(".csv")) return toTable(parseCsv(await file.text()));
  if (name.endsWith(".xlsx")) return readXlsx(file);
  throw new ImportFileError("Choose a .xlsx or .csv file.");
}
