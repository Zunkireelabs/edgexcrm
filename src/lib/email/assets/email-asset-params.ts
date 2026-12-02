// Inputs of the PUBLIC email image route (/api/public/email-assets/*). Strictly whitelisted: an icon name from a fixed list, colours as
// exactly six hex digits, a bounded size. No tenant data ever goes in the URL, so the images are safe to cache for a year.

export const ASSET_ICONS = ["plane", "cap", "file", "check", "cal", "compass"] as const;
export type AssetIcon = (typeof ASSET_ICONS)[number];

/** Line-icon paths (24x24 viewBox, stroke style), drawn inside the PNG by the image route. Never put into an email as SVG. */
export const ICON_PATHS: Record<AssetIcon, string[]> = {
  plane: ["M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"],
  cap: ["M22 10 12 5 2 10l10 5 10-5z", "M6 12v5c3 3 9 3 12 0v-5", "M22 10v6"],
  file: ["M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z", "M14 2v6h6", "M16 13H8", "M16 17H8"],
  check: ["M22 11.08V12a10 10 0 1 1-5.93-9.14", "M22 4 12 14.01l-3-3"],
  cal: ["M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z", "M16 2v4M8 2v4M3 10h18", "m9 16 2 2 4-4"],
  compass: ["M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z", "m16.24 7.76-1.8 5.41a2 2 0 0 1-1.27 1.27L7.76 16.24l1.8-5.41a2 2 0 0 1 1.27-1.27z"],
};

const HEX6 = /^[0-9a-fA-F]{6}$/;
const isIcon = (v: string | null): v is AssetIcon => !!v && (ASSET_ICONS as readonly string[]).includes(v);

export const ICON_SIZE = { min: 16, max: 256 } as const;
/** The glyph fills this share of the (transparent) PNG; the PNG is shown at ICON_IN_CIRCLE of its round <td bgcolor> circle,
 *  so the glyph ends up about 45% of the circle (like the approved mockup), not 25%. Pinned by tests. */
export const GLYPH_FILL = 0.9;
export const ICON_IN_CIRCLE = 0.5;
export const BANNER_SIZE = { width: 1200, height: 360 } as const;

/** `bg` is no longer used (the PNG is transparent, the circle is the email's own <td bgcolor>); a valid one is still accepted. */
export function parseIconParams(sp: URLSearchParams): { name: AssetIcon; fg: string; size: number } | null {
  const name = sp.get("name"), fg = sp.get("fg"), bg = sp.get("bg"), sizeRaw = sp.get("size");
  if (!isIcon(name) || !fg || !HEX6.test(fg) || (bg !== null && !HEX6.test(bg))) return null;
  const size = sizeRaw === null ? 56 : Number(sizeRaw);
  if (!Number.isInteger(size) || size < ICON_SIZE.min || size > ICON_SIZE.max) return null;
  return { name, fg: `#${fg.toUpperCase()}`, size };
}

export function parseBannerParams(sp: URLSearchParams): { icon: AssetIcon; color: string; accent: string } | null {
  const icon = sp.get("icon"), color = sp.get("color"), accent = sp.get("accent");
  if (!isIcon(icon) || !color || !HEX6.test(color) || !accent || !HEX6.test(accent)) return null;
  return { icon, color: `#${color.toUpperCase()}`, accent: `#${accent.toUpperCase()}` };
}

export const ASSET_CACHE_CONTROL = "public, max-age=31536000, s-maxage=31536000, immutable";
