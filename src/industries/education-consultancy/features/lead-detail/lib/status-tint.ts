// EDGEX-225: the soft colour set behind the student page's status selector. Status colours are tenant-chosen (bright red,
// yellow, near-black, even white), so the tint must always stay calm: red must never read as an error, and the status
// name must always be readable (WCAG AA, contrast >= 4.5:1 on the tint). For strong reds only the dot stays red: the
// name is in neutral dark ink, so a red status never looks like an error message.

export interface StatusTint {
  /** Card-top background: the colour mixed into white at ~6% (~4% for strong reds), always very light. */
  bg: string;
  /** 1px borders (selector, divider): the colour mixed into white at ~28%. */
  border: string;
  /** Status name: the colour darkened until it reads at >= 4.5:1 on `bg`; neutral dark ink (#101112) for strong reds. */
  text: string;
  /** The colour itself. */
  dot: string;
}

/** No colour, a bad hex, or a colour too light to tint with (white). */
export const NEUTRAL_TINT: StatusTint = { bg: "#f6f7f9", border: "#e8e9eb", text: "#101112", dot: "#9a9ea5" };

export const TEXT_MIN_CONTRAST = 4.5;
/** The tint never goes darker than this (relative luminance), whatever the colour. */
const BG_MIN_LUMINANCE = 0.9;

type RGB = [number, number, number];

function parseHex(hex: string | null | undefined): RGB | null {
  if (typeof hex !== "string") return null;
  const m = hex.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split("").map((c) => c + c).join("") : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
}

const toHex = (c: RGB) => `#${c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("")}`;

/** `amount` of the colour, the rest white. */
const mixWhite = (c: RGB, amount: number): RGB => c.map((v) => v * amount + 255 * (1 - amount)) as RGB;
/** Towards black by `t` (0 = unchanged, 1 = black). */
const darken = (c: RGB, t: number): RGB => c.map((v) => v * (1 - t)) as RGB;

export function relativeLuminance(c: RGB | string): number {
  const rgb = typeof c === "string" ? parseHex(c) : c;
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: RGB | string, b: RGB | string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Hue (0-360) and saturation (0-1), HSL. */
function hueSat([r, g, b]: RGB): { h: number; s: number } {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const d = max - min;
  if (d === 0) return { h: 0, s: 0 };
  const l = (max + min) / 2;
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return { h: (h * 60 + 360) % 360, s };
}

/** A strong red: the card top gets a lower mix and the name is in dark ink, so it never reads as an alarm. */
function isStrongRed(c: RGB): boolean {
  const { h, s } = hueSat(c);
  return (h >= 345 || h <= 15) && s >= 0.5;
}

/** The soft colour set for a status colour. Never throws; anything unusable gives NEUTRAL_TINT. */
export function statusTint(hex: string | null | undefined): StatusTint {
  const c = parseHex(hex);
  if (!c) return NEUTRAL_TINT;
  // White and near-white have nothing to tint with: neutral card top, but keep the colour's own dot.
  if (relativeLuminance(c) > 0.85) return { ...NEUTRAL_TINT, dot: toHex(c) };

  let amount = isStrongRed(c) ? 0.04 : 0.06;
  let bg = mixWhite(c, amount);
  // Dark colours (near-black) at 6% are still too grey: back off until the tint is very light.
  while (relativeLuminance(bg) <= BG_MIN_LUMINANCE && amount > 0.01) {
    amount -= 0.01;
    bg = mixWhite(c, amount);
  }

  const border = toHex(mixWhite(c, 0.28));
  // Strong red: the name is neutral dark ink; only the dot carries the red.
  if (isStrongRed(c)) return { bg: toHex(bg), border, text: NEUTRAL_TINT.text, dot: toHex(c) };

  let text = c;
  for (let t = 0; contrastRatio(text, bg) < TEXT_MIN_CONTRAST && t < 1; ) {
    t = Math.min(1, t + 0.04);
    text = darken(c, t);
  }

  return { bg: toHex(bg), border, text: toHex(text), dot: toHex(c) };
}
