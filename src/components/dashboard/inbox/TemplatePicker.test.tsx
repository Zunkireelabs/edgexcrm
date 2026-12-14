// @vitest-environment jsdom
//
// EDGEX-272: the template picker lists approved templates, fills blanks with a live preview, only lets a valid pick
// be sent, and says in plain words why templates can't load.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { TemplatePicker } from "./TemplatePicker";
import type { Template } from "@/lib/inbox/whatsapp-templates";

const INTAKE: Template = {
  name: "intake", language: "en", category: "UTILITY", headerText: "Hi {{1}}", headerParams: 1,
  bodyText: "Your {{1}} visit is on {{2}}.", bodyParams: 2, footerText: "Admizz", examples: { header: ["Ram"], body: ["UK", "Monday"] },
};
const HELLO: Template = {
  name: "hello_world", language: "en_US", category: "UTILITY", headerText: null, headerParams: 0,
  bodyText: "Welcome!", bodyParams: 0, footerText: null, examples: { header: [], body: [] },
};

const respond = (status: number, json: unknown) => vi.stubGlobal("fetch", vi.fn(async () => ({ ok: status < 400, status, json: async () => json })));

function open(onSend = vi.fn(async () => true)) {
  const onOpenChange = vi.fn();
  render(<TemplatePicker open onOpenChange={onOpenChange} conversationId="conv-1" onSend={onSend} />);
  return { onSend, onOpenChange };
}
const sendBtn = () => screen.getByRole("button", { name: "Send" });

beforeEach(() => respond(200, { data: { templates: [INTAKE, HELLO], unsupportedCount: 2 } }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TemplatePicker", () => {
  it("loads this chat's templates and lists them, with the unsupported count", async () => {
    open();
    expect(await screen.findByText("intake")).toBeInTheDocument();
    expect(screen.getByText("hello_world")).toBeInTheDocument();
    expect(screen.getByText("2 templates can't be sent from EdgeX yet.")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/v1/inbox/conversations/conv-1/templates");
    expect(sendBtn()).toBeDisabled();
  });

  it("fills blanks with Meta's examples as placeholders, previews live, and enables Send only when valid", async () => {
    const { onSend, onOpenChange } = open();
    fireEvent.click(await screen.findByText("intake"));
    const inputs = screen.getAllByRole("textbox");
    expect(inputs.map((i) => i.getAttribute("placeholder"))).toEqual(["Ram", "UK", "Monday"]);
    expect(screen.getByText((_, el) => el?.hasAttribute("data-template-preview") ?? false)).toHaveTextContent("Hi {{1}} Your {{1}} visit is on {{2}}. Admizz");

    fireEvent.change(inputs[0], { target: { value: "Sita" } });
    fireEvent.change(inputs[1], { target: { value: "Australia" } });
    expect(sendBtn()).toBeDisabled(); // one blank still empty
    fireEvent.change(inputs[2], { target: { value: "Friday    morning" } });
    expect(screen.getByText("A blank can't contain 4 or more spaces in a row.")).toBeInTheDocument();
    expect(sendBtn()).toBeDisabled();
    fireEvent.change(inputs[2], { target: { value: "Friday" } });
    const preview = screen.getByText((_, el) => el?.hasAttribute("data-template-preview") ?? false);
    expect(preview.textContent).toBe("Hi Sita\nYour Australia visit is on Friday.\nAdmizz");
    expect(sendBtn()).not.toBeDisabled();

    fireEvent.click(sendBtn());
    await waitFor(() => expect(onSend).toHaveBeenCalledWith({ name: "intake", language: "en", header: ["Sita"], body: ["Australia", "Friday"] }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("a template with no blanks can be sent straight away", async () => {
    const { onSend } = open();
    fireEvent.click(await screen.findByText("hello_world"));
    fireEvent.click(sendBtn());
    await waitFor(() => expect(onSend).toHaveBeenCalledWith({ name: "hello_world", language: "en_US", header: [], body: [] }));
  });

  it("a failed send keeps the window open", async () => {
    const { onOpenChange } = open(vi.fn(async () => false));
    fireEvent.click(await screen.findByText("hello_world"));
    fireEvent.click(sendBtn());
    await waitFor(() => expect(sendBtn()).not.toBeDisabled());
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("shows the NO_WABA_ID fix in plain words", async () => {
    respond(422, { error: { code: "NO_WABA_ID", message: "Add the WhatsApp Business Account ID in Settings → Communications to use templates." } });
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent("Add the WhatsApp Business Account ID in Settings → Communications to use templates.");
  });

  it("an empty list says where templates are made", async () => {
    respond(200, { data: { templates: [], unsupportedCount: 0 } });
    open();
    expect(await screen.findByText("No approved templates. Create one in WhatsApp Manager.")).toBeInTheDocument();
    expect(screen.queryByText(/can't be sent from EdgeX/)).toBeNull();
  });
});
