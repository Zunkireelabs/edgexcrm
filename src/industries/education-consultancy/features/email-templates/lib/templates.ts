// The ready emails and the designs (ported from the approved mockup, mockups/email-templates-reference.js).
// Pure data: no network, no database. Words use {{placeholders}} that are filled when previewing and sending.

export const DESIGN_IDS = ["clean", "celebrate", "card", "note", "letter"] as const;
export type DesignId = (typeof DESIGN_IDS)[number];

export const EMAIL_IDS = ["visa", "offer", "docs", "submitted", "reminder", "welcome", "blank"] as const;
export type EmailId = (typeof EMAIL_IDS)[number];

export const ICON_NAMES = ["plane", "cap", "file", "check", "cal", "compass"] as const;
export type IconName = (typeof ICON_NAMES)[number];

export const isDesignId = (v: unknown): v is DesignId => typeof v === "string" && (DESIGN_IDS as readonly string[]).includes(v);
export const isEmailId = (v: unknown): v is EmailId => typeof v === "string" && (EMAIL_IDS as readonly string[]).includes(v);

export interface DesignInfo { id: DesignId; name: string; desc: string; best: string }
export const DESIGNS: DesignInfo[] = [
  { id: "clean", name: "Clean", desc: "Professional and calm. Logo on top, white card, full footer.", best: "Everyday emails" },
  { id: "celebrate", name: "Celebration", desc: "Big navy banner with a gold icon for good news.", best: "Visa, offers" },
  { id: "card", name: "Centered card", desc: "Everything centered on a soft background, gold top edge.", best: "Updates, welcomes" },
  { id: "note", name: "Personal note", desc: "Looks like the counsellor wrote it. Light branding.", best: "Follow-ups, reminders" },
  { id: "letter", name: "Letterhead", desc: "Logo, colour bar, dark footer (today's design).", best: "Formal notices" },
];

export type EmailCategory = "Visa" | "Applications" | "Documents" | "Reminders" | "General";
export const CATEGORIES: ("All" | EmailCategory)[] = ["All", "Visa", "Applications", "Documents", "Reminders", "General"];

/** The "Your application" panel: how many journey steps are done (0..4; the next one is highlighted). null = no journey. */
export interface ReadyEmail {
  id: EmailId;
  name: string;
  category: EmailCategory;
  desc: string;
  icon: IconName | null;
  /** A banner image on top (visa/offer/welcome), in designs that show one. */
  banner: boolean;
  /** Journey steps done, fixed by the ready email (NOT computed from pipeline stages). null = no journey. */
  step: number | null;
  /** Show the University / Country / Course / Intake rows. */
  facts: boolean;
  subject: string;
  preheader: string;
  /** Placeholder-free preview line used when the preheader's own placeholders have no value. It never blocks Send. */
  preheaderFallback: string;
  eyebrow: string;
  heading: string;
  bodyHtml: string;
  ctaLabel: string;
  signoff: string;
}

const P = (t: string) => `<p style="margin:0 0 16px">${t}</p>`;
const BOX = (title: string, text: string) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 20px"><tr><td style="border-left:3px solid #F2C230;padding:2px 0 2px 16px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:23px;color:#1B2133"><div style="font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#6B7385;font-weight:bold;margin-bottom:4px">${title}</div>${text}</td></tr></table>`;
const CHECK = (items: string[]) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px">${items
    .map(
      (i) =>
        `<tr><td width="32" valign="top" style="padding:11px 0;border-bottom:1px solid #EEF0F4"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="12" height="12" style="width:12px;height:12px;border:2px solid #0D1475;font-size:0;line-height:0">&nbsp;</td></tr></table></td><td style="padding:11px 0;border-bottom:1px solid #EEF0F4;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:22px;color:#1B2133">${i}</td></tr>`,
    )
    .join("")}</table>`;
const DATE = (mon: string, day: string, dow: string, lines: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 22px"><tr><td width="78" valign="top" style="width:78px;border:1px solid #E6E8EF;text-align:center;font-family:Arial,Helvetica,sans-serif"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="#0D1475" align="center" style="background:#0D1475;color:#ffffff;font-size:11px;font-weight:bold;letter-spacing:1.5px;padding:6px 0">${mon}</td></tr><tr><td align="center" style="font-size:32px;line-height:40px;font-weight:bold;color:#1B2133;padding-top:4px">${day}</td></tr><tr><td align="center" style="font-size:11px;color:#6B7385;padding-bottom:9px">${dow}</td></tr></table></td><td valign="middle" style="padding-left:18px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:24px;color:#1B2133">${lines}</td></tr></table>`;

export const READY_EMAILS: ReadyEmail[] = [
  {
    id: "visa", name: "Visa approved", category: "Visa", desc: "Congratulations and what to do before flying.", icon: "plane", banner: true, step: 4, facts: true,
    subject: "Congratulations {{first_name}}, your visa is approved!",
    preheader: "Your student visa for {{country}} is granted. Here is what to do before you fly.",
    preheaderFallback: "Your student visa has been granted. Here is what to do before you fly.",
    eyebrow: "Visa approved", heading: "Congratulations, {{first_name}}! Your visa is approved.",
    bodyHtml:
      P("We are thrilled for you. Your student visa for {{country}} has been granted, and you are one big step closer to starting at {{university}}.") +
      BOX("Before you fly", "Book your flight · Arrange accommodation · Buy health cover · Keep printed copies of your visa and offer letter") +
      P("Book a short pre-departure session and we will go through everything together."),
    ctaLabel: "Book pre-departure session", signoff: "Warm regards,",
  },
  {
    id: "offer", name: "Offer letter received", category: "Applications", desc: "An offer arrived: next steps and the deadline.", icon: "cap", banner: true, step: 3, facts: true,
    subject: "Great news: you have an offer from {{university}}",
    preheader: "{{university}} has offered you a place. Please read the next steps.",
    preheaderFallback: "You have received an offer. Here are the next steps.",
    eyebrow: "Offer received", heading: "You have an offer from {{university}}",
    bodyHtml:
      P("Hi {{first_name}}, great news. {{university}} has offered you a place in the {{course}}.") +
      BOX("Accept by", "[[deadline]]") +
      P("Next, we will help you accept the offer, pay the deposit and get your enrolment confirmation for the visa."),
    ctaLabel: "View my offer", signoff: "Warm regards,",
  },
  {
    id: "docs", name: "Documents needed", category: "Documents", desc: "Ask for missing documents, clearly listed.", icon: "file", banner: false, step: null, facts: false,
    subject: "{{first_name}}, we need a few documents from you",
    preheader: "A few documents are missing. Please upload them as soon as you can.",
    preheaderFallback: "A few documents are missing. Please upload them as soon as you can.",
    eyebrow: "Action needed", heading: "A few documents are missing",
    bodyHtml:
      P("Hi {{first_name}}, to move your application forward we still need:") +
      CHECK(["Passport (front page, clear scan)", "Academic transcripts", "English test result (IELTS or PTE)"]) +
      P("Please upload them as soon as you can so there is no delay."),
    ctaLabel: "Upload documents", signoff: "Warm regards,",
  },
  {
    id: "submitted", name: "Application submitted", category: "Applications", desc: "Confirm the application and what happens next.", icon: "check", banner: false, step: 2, facts: true,
    subject: "Your application to {{university}} has been submitted",
    preheader: "Universities usually reply in 2 to 4 weeks. We will tell you the moment we hear.",
    preheaderFallback: "Universities usually reply in 2 to 4 weeks. We will tell you the moment we hear.",
    eyebrow: "Submitted", heading: "Your application is on its way",
    bodyHtml:
      P("Hi {{first_name}}, we have submitted your application to {{university}} for the {{course}}.") +
      BOX("What happens next", "Universities usually reply in 2–4 weeks. We will email you the moment we hear back.") +
      P("Nothing else is needed from you right now."),
    ctaLabel: "", signoff: "Warm regards,",
  },
  {
    id: "reminder", name: "Appointment reminder", category: "Reminders", desc: "Date, time, place and what to bring.", icon: "cal", banner: false, step: null, facts: false,
    subject: "Reminder: your counselling session",
    preheader: "Please bring your passport and certificates.",
    preheaderFallback: "Please bring your passport and certificates.",
    eyebrow: "Reminder", heading: "See you soon, {{first_name}}",
    bodyHtml:
      DATE("[[month]]", "[[day]]", "[[weekday]]", "<b>[[time]]</b> · about 45 minutes<br>[[place]]") +
      P("Please bring your passport, academic certificates and any test results you have.") +
      P("Need a different time? Just reply to this team and we will find one that works."),
    ctaLabel: "", signoff: "Warm regards,",
  },
  {
    id: "welcome", name: "Welcome", category: "General", desc: "First email to a new student. Warm and short.", icon: "compass", banner: true, step: null, facts: false,
    subject: "Welcome to {{company}}, {{first_name}}",
    preheader: "Meet your counsellor and see what happens next on your study abroad journey.",
    preheaderFallback: "Meet your counsellor and see what happens next on your study abroad journey.",
    eyebrow: "Welcome", heading: "Welcome, {{first_name}}",
    bodyHtml:
      P("Thank you for choosing {{company}} for your study abroad journey. We are glad to have you with us.") +
      P("{{counselor}} will be your counsellor, guiding you from choosing a course all the way to your visa."),
    ctaLabel: "Book your first session", signoff: "Warm regards,",
  },
  {
    id: "blank", name: "Write your own", category: "General", desc: "Empty message in your chosen design.", icon: null, banner: false, step: null, facts: false,
    subject: "", preheader: "",
    preheaderFallback: "", eyebrow: "", heading: "Hi {{first_name}},", bodyHtml: P("Write your message here."), ctaLabel: "", signoff: "Warm regards,",
  },
];

/** Words staff must replace before sending are written as [[name]] (shown as amber chips in the editor). Send is blocked while any is left. */
export function readyEmail(id: EmailId): ReadyEmail {
  return READY_EMAILS.find((e) => e.id === id) ?? READY_EMAILS[READY_EMAILS.length - 1];
}
