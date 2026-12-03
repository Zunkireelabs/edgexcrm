// The live email in the New email pop-up sits inside the app's page, where Tailwind's preflight resets lists, margins, links,
// images and box-sizing. A real mail client does not. This SCOPED reset (only inside `.tpl-live-email`) makes ul / ol / li / p / a
// / img / table render the way a plain email client draws them, so staff see what the student will see. It never touches the
// email's own inline styles (those always win); it only restores the browser defaults that preflight removed.
export const LIVE_EMAIL_CLASS = "tpl-live-email";

export const LIVE_EMAIL_RESET_CSS = `
.${LIVE_EMAIL_CLASS},.${LIVE_EMAIL_CLASS} *{box-sizing:content-box}
.${LIVE_EMAIL_CLASS} ul{list-style:disc outside;margin:1em 0;padding-left:40px}
.${LIVE_EMAIL_CLASS} ol{list-style:decimal outside;margin:1em 0;padding-left:40px}
.${LIVE_EMAIL_CLASS} ul ul{list-style-type:circle;margin:0}
.${LIVE_EMAIL_CLASS} li{display:list-item}
.${LIVE_EMAIL_CLASS} p:not([style]){margin:1em 0}
.${LIVE_EMAIL_CLASS} a:not([style]){color:LinkText;text-decoration:underline}
.${LIVE_EMAIL_CLASS} img{display:inline;max-width:100%;vertical-align:baseline}
.${LIVE_EMAIL_CLASS} table{border-collapse:separate;border-spacing:0;text-indent:0}
.${LIVE_EMAIL_CLASS} h1:not([style]){font-size:2em;font-weight:bold;margin:.67em 0}
`.trim();
