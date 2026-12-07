import { describe, it, expect } from "vitest";
import {
  MAX_EMAIL_ATTACHMENTS,
  MAX_EMAIL_ATTACHMENT_TOTAL_BYTES,
  attachmentSetProblem,
  deviceFileProblem,
  fileExtension,
} from "./attachment-limits";

const MB = 1024 * 1024;

describe("limits (EDGEX-202)", () => {
  it("10 files and 15 MB raw, in one place", () => {
    expect(MAX_EMAIL_ATTACHMENTS).toBe(10);
    expect(MAX_EMAIL_ATTACHMENT_TOTAL_BYTES).toBe(15 * MB);   // not raised: base64 adds ~33%, inboxes reject past 25 MB
  });

  it("a set of 10 files within 15 MB is fine; 11 files or 15 MB + 1 byte is not", () => {
    expect(attachmentSetProblem(Array(10).fill(MB))).toBeNull();
    expect(attachmentSetProblem([15 * MB])).toBeNull();
    expect(attachmentSetProblem(Array(11).fill(1))).toMatch(/up to 10 files/);
    expect(attachmentSetProblem([15 * MB, 1])).toMatch(/at most 15 MB/);
  });
});

describe("allowed types: extension AND MIME", () => {
  const ok: [string, string][] = [
    ["a.pdf", "application/pdf"], ["a.doc", "application/msword"],
    ["a.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["a.xls", "application/vnd.ms-excel"], ["a.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ["a.ppt", "application/vnd.ms-powerpoint"], ["a.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    ["a.jpg", "image/jpeg"], ["a.JPEG", "image/jpeg"], ["a.png", "image/png"], ["a.webp", "image/webp"],
    ["a.heic", "image/heic"], ["a.heic", ""], ["a.txt", "text/plain"], ["a.csv", "text/csv"], ["a.csv", "application/vnd.ms-excel"],
  ];
  it.each(ok)("%s (%s) is allowed", (name, type) => expect(deviceFileProblem({ name, type })).toBeNull());

  it("blocks other types with a clear message", () => {
    for (const name of ["virus.exe", "run.bat", "page.html", "x.svg", "x.zip", "x.js", "noextension"]) {
      expect(deviceFileProblem({ name, type: "application/octet-stream" })).toMatch(/can't be attached.*Allowed types/);
    }
  });

  it("a file renamed to .pdf whose MIME says something else is refused", () => {
    expect(deviceFileProblem({ name: "evil.pdf", type: "application/x-msdownload" })).toMatch(/doesn't look like a real PDF/);
    expect(deviceFileProblem({ name: "evil.pdf", type: "" })).toMatch(/doesn't look like a real PDF/);   // an empty type is tolerated for HEIC only
    expect(deviceFileProblem({ name: "evil.png", type: "image/jpeg" })).not.toBeNull();
  });

  it("reads the extension after the last dot, case-insensitively", () => {
    expect(fileExtension("My.Report.PDF")).toBe("pdf");
    expect(fileExtension("none")).toBe("");
  });
});
