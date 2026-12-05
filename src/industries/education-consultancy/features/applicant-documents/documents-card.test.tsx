// @vitest-environment jsdom
//
// Coverage for the Phase 2 UI: the empty state, category grouping, the
// canManage gate (no upload controls for a read-only viewer), the
// per-document delete gate (mirrors the server's admin-or-uploader rule —
// a review finding on PR #533: canManage alone is broader than the server's
// actual DELETE authorization, so an editor who isn't the uploader used to
// see a Delete button the server would then 403), the processing-status
// badge (a review finding on PR #534: a document that fails ingestion used
// to look identical to a fully ready one, since nothing read `status`), and
// that deleting a document actually calls DELETE and removes it from the
// list. Upload's presigned-PUT + checksum path is exercised by the manual
// smoke test (docs/APPLICANT-DOCUMENTS-STATUS.md §2c), not here — jsdom's
// crypto.subtle support is inconsistent across environments, and the API
// contract itself already has full route-level test coverage.

import { answerConfirm } from "@/components/ui/confirm-test-utils";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { ApplicantDocumentsCard } from "./documents-card";

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: { success: (...a: unknown[]) => toastSuccess(...a), error: (...a: unknown[]) => toastError(...a) },
}));

const PASSPORT_DOC = {
  id: "doc-1",
  document_type: "passport",
  name: "passport.pdf",
  original_filename: "passport.pdf",
  mime_type: "application/pdf",
  file_size: 12345,
  status: "uploaded",
  processing_error: null as string | null,
  current_version_id: "v1",
  uploaded_by: "user-1",
  created_at: new Date().toISOString(),
};

const TRANSCRIPT_DOC = {
  ...PASSPORT_DOC,
  id: "doc-2",
  document_type: "transcript",
  name: "transcript.pdf",
  original_filename: "transcript.pdf",
};

function mockFetch(initialDocuments: typeof PASSPORT_DOC[]) {
  // The fake server's own list: a DELETE really removes the document, so the card's refetch after a delete agrees with it.
  let documents = [...initialDocuments];
  return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";

    if (url.endsWith("/documents") && method === "GET") {
      return Promise.resolve({
        ok: true,
        json: async () => ({ data: { documents, by_category: {} } }),
      } as Response);
    }
    if (url.match(/\/api\/v1\/documents\/[\w-]+$/) && method === "DELETE") {
      const id = url.split("/").pop();
      documents = documents.filter((d) => d.id !== id);
      return Promise.resolve({ ok: true, json: async () => ({ data: { deleted: true } }) } as Response);
    }
    return Promise.resolve({ ok: false, status: 404, json: async () => ({ error: { message: "not found" } }) } as Response);
  });
}

describe("ApplicantDocumentsCard", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
  });

  afterEach(() => {
    cleanup();
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("renders the empty state when there are no documents", async () => {
    global.fetch = mockFetch([]) as unknown as typeof fetch;

    render(<ApplicantDocumentsCard leadId="lead-1" canManage={true} currentUserId="user-1" isAdmin={false} />);

    await waitFor(() => expect(screen.getByText(/no documents yet/i)).toBeInTheDocument());
    expect(screen.getByText("0")).toBeInTheDocument();
  });

  it("groups documents by category and shows the total count", async () => {
    global.fetch = mockFetch([PASSPORT_DOC, TRANSCRIPT_DOC]) as unknown as typeof fetch;

    render(<ApplicantDocumentsCard leadId="lead-1" canManage={true} currentUserId="user-1" isAdmin={false} />);

    await waitFor(() => expect(screen.getByText("passport.pdf")).toBeInTheDocument());
    expect(screen.getByText("transcript.pdf")).toBeInTheDocument();
    // passport -> Personal Identity, transcript -> Academic Records (DOCUMENT_TYPE_CATEGORY)
    expect(screen.getByText("Personal Identity")).toBeInTheDocument();
    expect(screen.getByText("Academic Records")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
  });

  it("hides the upload controls for a read-only viewer (canManage=false)", async () => {
    global.fetch = mockFetch([PASSPORT_DOC]) as unknown as typeof fetch;

    render(<ApplicantDocumentsCard leadId="lead-1" canManage={false} currentUserId="user-1" isAdmin={false} />);

    await waitFor(() => expect(screen.getByText("passport.pdf")).toBeInTheDocument());
    expect(screen.queryByTitle("Upload documents")).not.toBeInTheDocument();
  });

  it("REGRESSION (PR #533 review): hides Delete for an editor who can manage but did not upload the document", async () => {
    global.fetch = mockFetch([PASSPORT_DOC]) as unknown as typeof fetch;

    // canManage=true (e.g. a counselor with edit rights) but neither the
    // uploader (PASSPORT_DOC.uploaded_by === "user-1") nor an admin — the
    // server's DELETE route would 403 this caller, so the button must not
    // even render.
    render(<ApplicantDocumentsCard leadId="lead-1" canManage={true} currentUserId="user-2" isAdmin={false} />);

    await waitFor(() => expect(screen.getByText("passport.pdf")).toBeInTheDocument());
    expect(screen.queryByTitle("Delete")).not.toBeInTheDocument();
  });

  it("shows Delete for the original uploader even without admin rights", async () => {
    global.fetch = mockFetch([PASSPORT_DOC]) as unknown as typeof fetch;

    render(<ApplicantDocumentsCard leadId="lead-1" canManage={true} currentUserId="user-1" isAdmin={false} />);

    await waitFor(() => expect(screen.getByText("passport.pdf")).toBeInTheDocument());
    expect(screen.getByTitle("Delete")).toBeInTheDocument();
  });

  it("shows Delete for an admin regardless of who uploaded the document", async () => {
    global.fetch = mockFetch([PASSPORT_DOC]) as unknown as typeof fetch;

    render(<ApplicantDocumentsCard leadId="lead-1" canManage={true} currentUserId="user-2" isAdmin={true} />);

    await waitFor(() => expect(screen.getByText("passport.pdf")).toBeInTheDocument());
    expect(screen.getByTitle("Delete")).toBeInTheDocument();
  });

  it("shows no status badge for a normal uploaded/ready document (no news is good news)", async () => {
    global.fetch = mockFetch([{ ...PASSPORT_DOC, status: "ready" }]) as unknown as typeof fetch;

    render(<ApplicantDocumentsCard leadId="lead-1" canManage={true} currentUserId="user-1" isAdmin={false} />);

    await waitFor(() => expect(screen.getByText("passport.pdf")).toBeInTheDocument());
    expect(screen.queryByText("Processing")).not.toBeInTheDocument();
    expect(screen.queryByText("AI couldn't read this file")).not.toBeInTheDocument();
  });

  it("shows a Processing badge while the document is queued or processing", async () => {
    global.fetch = mockFetch([{ ...PASSPORT_DOC, status: "processing" }]) as unknown as typeof fetch;

    render(<ApplicantDocumentsCard leadId="lead-1" canManage={true} currentUserId="user-1" isAdmin={false} />);

    await waitFor(() => expect(screen.getByText("passport.pdf")).toBeInTheDocument());
    expect(screen.getByText("Processing")).toBeInTheDocument();
  });

  it("REGRESSION (PR #534 review): shows a Failed badge with the error in a tooltip when ingestion fails", async () => {
    global.fetch = mockFetch([
      { ...PASSPORT_DOC, status: "failed", processing_error: "OCR could not read the scanned page" },
    ]) as unknown as typeof fetch;

    render(<ApplicantDocumentsCard leadId="lead-1" canManage={true} currentUserId="user-1" isAdmin={false} />);

    await waitFor(() => expect(screen.getByText("passport.pdf")).toBeInTheDocument());
    const badge = screen.getByText("AI couldn't read this file");
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveAttribute("title", "File is saved. OCR could not read the scanned page");
  });

  it("shows an amber 'Not readable by AI yet' badge (not a red failure) when the error is a temporary quota/429", async () => {
    global.fetch = mockFetch([
      { ...PASSPORT_DOC, status: "failed", processing_error: 'OpenAI embeddings request failed (429): "You have no quota"' },
    ]) as unknown as typeof fetch;

    render(<ApplicantDocumentsCard leadId="lead-1" canManage={true} currentUserId="user-1" isAdmin={false} />);

    await waitFor(() => expect(screen.getByText("passport.pdf")).toBeInTheDocument());
    const badge = screen.getByText("Not readable by AI yet");
    expect(badge.getAttribute("title")).toMatch(/File is saved/);
    expect(screen.queryByText("AI couldn't read this file")).not.toBeInTheDocument();
  });

  it("deletes a document and removes it from the list", async () => {
    const fetchMock = mockFetch([PASSPORT_DOC]);
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<ApplicantDocumentsCard leadId="lead-1" canManage={true} currentUserId="user-1" isAdmin={false} />);

    await waitFor(() => expect(screen.getByText("passport.pdf")).toBeInTheDocument());

    fireEvent.click(screen.getByTitle("Delete"));
    await answerConfirm("confirm");

    await waitFor(() => expect(screen.queryByText("passport.pdf")).not.toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/documents/doc-1",
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(toastSuccess).toHaveBeenCalledWith("Document deleted");
  });

  it("Cancel in the delete pop-up does not call the API", async () => {
    const fetchMock = mockFetch([PASSPORT_DOC]);
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<ApplicantDocumentsCard leadId="lead-1" canManage={true} currentUserId="user-1" isAdmin={false} />);
    await waitFor(() => expect(screen.getByText("passport.pdf")).toBeInTheDocument());
    fireEvent.click(screen.getByTitle("Delete"));
    await answerConfirm("cancel");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(fetchMock).not.toHaveBeenCalledWith("/api/v1/documents/doc-1", expect.objectContaining({ method: "DELETE" }));
    expect(screen.getByText("passport.pdf")).toBeInTheDocument();
  });

  it("page variant: search filters documents by name or type", async () => {
    global.fetch = mockFetch([PASSPORT_DOC, TRANSCRIPT_DOC]) as unknown as typeof fetch;

    render(<ApplicantDocumentsCard leadId="lead-1" canManage={true} currentUserId="user-1" isAdmin={false} />);
    await waitFor(() => expect(screen.getByText("passport.pdf")).toBeInTheDocument());

    fireEvent.change(screen.getByPlaceholderText(/search by name or type/i), { target: { value: "transcript" } });

    expect(screen.queryByText("passport.pdf")).not.toBeInTheDocument();
    expect(screen.getByText("transcript.pdf")).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/search by name or type/i), { target: { value: "zzz" } });
    expect(screen.getByText(/no documents match/i)).toBeInTheDocument();
  });

  it("summary variant: lists only the 3 newest, ungrouped, with a link to the full page", async () => {
    const many = Array.from({ length: 7 }, (_, i) => ({
      ...PASSPORT_DOC,
      id: `doc-${i}`,
      name: `file-${i}.pdf`,
      original_filename: `file-${i}.pdf`,
      // higher i = newer
      created_at: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(),
    }));
    global.fetch = mockFetch(many) as unknown as typeof fetch;

    render(<ApplicantDocumentsCard leadId="lead-1" canManage={true} currentUserId="user-1" isAdmin={false} variant="summary" />);
    await waitFor(() => expect(screen.getByText("file-6.pdf")).toBeInTheDocument());

    expect(screen.getByText("file-4.pdf")).toBeInTheDocument();
    expect(screen.queryByText("file-3.pdf")).not.toBeInTheDocument();
    expect(screen.queryByText("file-0.pdf")).not.toBeInTheDocument();
    // no category headings, no search box, no grid toggle in the compact card
    expect(screen.queryByText("Personal Identity")).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/search by name or type/i)).not.toBeInTheDocument();
    expect(screen.queryByTitle(/switch to grid view/i)).not.toBeInTheDocument();
    // total count still reflects every document, and the link goes to the dedicated page
    expect(screen.getByText("7")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /view all 7 documents/i })).toHaveAttribute("href", "/leads/lead-1/documents");
  });

  it("summary variant: the link is always shown when there are documents, even for 1", async () => {
    global.fetch = mockFetch([PASSPORT_DOC]) as unknown as typeof fetch;

    render(<ApplicantDocumentsCard leadId="lead-1" canManage={true} currentUserId="user-1" isAdmin={false} variant="summary" />);

    await waitFor(() => expect(screen.getByText("passport.pdf")).toBeInTheDocument());
    expect(screen.getByRole("link", { name: /open documents page/i })).toHaveAttribute("href", "/leads/lead-1/documents");
  });

  it("summary variant: empty state has no link", async () => {
    global.fetch = mockFetch([]) as unknown as typeof fetch;

    render(<ApplicantDocumentsCard leadId="lead-1" canManage={true} currentUserId="user-1" isAdmin={false} variant="summary" />);

    await waitFor(() => expect(screen.getByText(/no documents yet/i)).toBeInTheDocument());
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("an unknown document type (added to the DB before the UI) shows as Other and never crashes search", async () => {
    const odd = { ...PASSPORT_DOC, id: "doc-x", name: "mystery.pdf", document_type: "brand_new_type" };
    global.fetch = mockFetch([odd as typeof PASSPORT_DOC]) as unknown as typeof fetch;

    render(<ApplicantDocumentsCard leadId="lead-1" canManage={true} currentUserId="user-1" isAdmin={false} />);
    await waitFor(() => expect(screen.getByText("mystery.pdf")).toBeInTheDocument());

    fireEvent.change(screen.getByPlaceholderText(/search by name or type/i), { target: { value: "other" } });
    expect(screen.getByText("mystery.pdf")).toBeInTheDocument();
  });
});
