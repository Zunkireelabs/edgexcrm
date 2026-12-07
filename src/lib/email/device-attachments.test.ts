import { describe, it, expect } from "vitest";
import {
  attachmentLogFields,
  attachmentRecords,
  checkCombinedAttachments,
  prepareDeviceAttachments,
  readSendRequest,
  safeAttachmentName,
} from "./device-attachments";

const MB = 1024 * 1024;
const file = (name: string, type: string, size = 10) => new File([new Uint8Array(size).fill(7)], name, { type });
const att = (filename: string, size: number, contentType = "application/pdf") => ({ filename, content: Buffer.alloc(size), contentType });

function multipart(payload: unknown, files: File[], extraHeaders: Record<string, string> = {}) {
  const form = new FormData();
  form.append("payload", typeof payload === "string" ? payload : JSON.stringify(payload));
  for (const f of files) form.append("files", f, f.name);
  return new Request("http://x/api/v1/email/send", { method: "POST", body: form, headers: extraHeaders });
}

describe("readSendRequest", () => {
  it("a JSON request is read exactly as before (no files)", async () => {
    const req = new Request("http://x", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ subject: "Hi" }) });
    const r = await readSendRequest(req);
    expect(r).toMatchObject({ ok: true, body: { subject: "Hi" }, deviceFiles: [] });
  });

  it("a bare { json } stand-in (no headers) is still read as JSON", async () => {
    const r = await readSendRequest({ json: async () => ({ a: 1 }) } as unknown as Request);
    expect(r).toMatchObject({ ok: true, body: { a: 1 }, deviceFiles: [] });
  });

  it("multipart: the JSON comes from the payload field and the files arrive as files", async () => {
    const r = await readSendRequest(multipart({ subject: "Hi", to: ["a@b.com"] }, [file("a.pdf", "application/pdf"), file("b.png", "image/png")]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.body).toEqual({ subject: "Hi", to: ["a@b.com"] });
    expect(r.deviceFiles.map((f) => f.name)).toEqual(["a.pdf", "b.png"]);
  });

  it("multipart with a missing / invalid payload is a 422, not a crash", async () => {
    for (const bad of ["not json", "[]", "null"]) {
      const r = await readSendRequest(multipart(bad, []));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.response.status).toBe(422);
    }
  });

  it("an upload declared bigger than 15 MB + overhead is refused before it is read (413)", async () => {
    const r = await readSendRequest(multipart({}, [], { "content-length": String(17 * MB) }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.response.status).toBe(413);
      expect((await r.response.json()).error.code).toBe("ATTACHMENTS_TOO_LARGE");
    }
  });
});

describe("prepareDeviceAttachments", () => {
  it("no files: nothing to do", async () => {
    expect(await prepareDeviceAttachments([])).toEqual({ ok: true, attachments: [] });
  });

  it("reads allowed files into memory with their name, type and bytes", async () => {
    const r = await prepareDeviceAttachments([file("offer.pdf", "application/pdf", 5)]);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.attachments).toHaveLength(1);
      expect(r.attachments[0]).toMatchObject({ filename: "offer.pdf", contentType: "application/pdf" });
      expect([...r.attachments[0].content]).toEqual([7, 7, 7, 7, 7]);
    }
  });

  it.each([
    ["more than 10 files", Array.from({ length: 11 }, (_, i) => file(`f${i}.pdf`, "application/pdf")), "TOO_MANY_ATTACHMENTS"],
    ["a blocked type (.exe)", [file("setup.exe", "application/x-msdownload")], "ATTACHMENT_TYPE_NOT_ALLOWED"],
    ["a file renamed to .pdf with the wrong MIME", [file("fake.pdf", "application/x-msdownload")], "ATTACHMENT_TYPE_NOT_ALLOWED"],
    ["an empty file", [file("empty.pdf", "application/pdf", 0)], "ATTACHMENT_EMPTY"],
    ["over 15 MB in total", [file("a.pdf", "application/pdf", 8 * MB), file("b.pdf", "application/pdf", 8 * MB)], "ATTACHMENTS_TOO_LARGE"],
  ])("rejects %s, all-or-nothing", async (_n, files, code) => {
    const r = await prepareDeviceAttachments(files as File[]);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(400);
      expect(r.code).toBe(code);
    }
  });

  it("10 files that fit in 15 MB are accepted", async () => {
    const r = await prepareDeviceAttachments(Array.from({ length: 10 }, (_, i) => file(`f${i}.pdf`, "application/pdf", 1 * MB)));
    expect(r.ok).toBe(true);
  });

  it("file names are made safe for a mail header", async () => {
    expect(safeAttachmentName("../../etc/passwd.pdf")).toBe(".._.._etc_passwd.pdf");
    expect(safeAttachmentName("a\r\nBcc: x@y.com.pdf")).not.toMatch(/[\r\n]/);
    expect(safeAttachmentName("   ")).toBe("attachment");
    expect(safeAttachmentName("x".repeat(500)).length).toBe(200);
  });
});

describe("combined check, records and logs", () => {
  it("EdgeX documents and computer files count together", () => {
    expect(checkCombinedAttachments([att("a", 1), att("b", 1)], [att("c", 1)])).toBeNull();
    expect(checkCombinedAttachments(Array.from({ length: 6 }, (_, i) => att(`e${i}`, 1)), Array.from({ length: 5 }, (_, i) => att(`c${i}`, 1)))?.code).toBe("TOO_MANY_ATTACHMENTS");
    expect(checkCombinedAttachments([att("a", 9 * MB)], [att("b", 7 * MB)])?.code).toBe("ATTACHMENTS_TOO_LARGE");
  });

  it("history records names, sizes, types and source: never the bytes", () => {
    const records = attachmentRecords([att("offer.pdf", 3)], [att("scan.png", 5, "image/png")]);
    expect(records).toEqual([
      { filename: "offer.pdf", size: 3, content_type: "application/pdf", source: "edgex" },
      { filename: "scan.png", size: 5, content_type: "image/png", source: "computer" },
    ]);
    expect(JSON.stringify(records)).not.toMatch(/content"|"data"|base64/);
  });

  it("log fields are counts and bytes only", () => {
    expect(attachmentLogFields([att("secret-name.pdf", 3)], [att("other.pdf", 4)])).toEqual({ attachmentCount: 2, totalBytes: 7 });
  });
});
