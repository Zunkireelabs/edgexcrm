// EDGEX-218: how Inbox channels are shown in the browser. Display only: nothing here is ever written back.

type ChannelLike = { provider: string };
type ConversationLike = Record<string, unknown>;

// Brand names typed in any case get their real spelling ("Whatsapp" → "WhatsApp"). Only real brand names from providerLabel():
// "email" / "sandbox" are ordinary words, so "Admissions email" stays as typed.
const BRANDS = ["WhatsApp", "Messenger", "Instagram"];
const BRAND_RE = new RegExp(`\\b(${BRANDS.join("|")})\\b`, "gi");

/** A channel's display_name with brand names spelled right, whole words only, any case. */
export function brandChannelName(name: string): string {
  return name.replace(BRAND_RE, (m) => BRANDS.find((b) => b.toLowerCase() === m.toLowerCase()) ?? m);
}

/** Test ("sandbox") channels and their chats are for owners and admins only; clients never see them. */
export function canSeeSandbox(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

export function visibleChannels<T extends ChannelLike>(channels: T[], role: string | null | undefined): T[] {
  return canSeeSandbox(role) ? channels : channels.filter((c) => c.provider !== "sandbox");
}

export function visibleConversations<T extends ConversationLike>(rows: T[], role: string | null | undefined): T[] {
  return canSeeSandbox(role) ? rows : rows.filter((r) => r.provider !== "sandbox");
}
