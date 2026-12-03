/*
 * Zunkiree Chat: a themeable website chat widget.
 *
 * One file, no build step, no dependencies. Styles live in a shadow root, so the host page's CSS cannot
 * leak in and ours cannot leak out. Everything a tenant or project may change is in the theme config
 * (colors, logo, wording, topics, links); the screens do not change per project.
 *
 * Messages: with `connection: { inbox }` in the config the widget talks to a Chatwoot API inbox. It first asks the EdgeX
 * session endpoint (same origin as this script) for a visitor id and its signature, then calls Chatwoot's public client API
 * with that signature on every request. Without `connection` it uses a built-in MOCK transport (scripted replies, nothing
 * sent anywhere) for local work. A custom transport can also be passed as `config.transport` (same three-method shape).
 *
 * Usage:
 *   <script src="https://crm.example.com/chat-widget/chat-widget.js"></script>
 *   <script>ZunkireeChat.init({ brand: { name: "Admizz Education", logo: "/logo.webp" }, ... })</script>
 */
(function () {
  "use strict";
  if (window.ZunkireeChat) return;

  var DEFAULT_CONFIG = {
    brand: {
      name: "Our team",
      primary: "#001353", // header, visitor bubbles, links
      primaryDark: "#0D1282", // header gradient end
      accent: "#FDED22", // launcher, send button, accents (must be readable with `primary` text on it)
      logo: "", // a logo that reads on the primary color (a white one); optional
    },
    greeting: "Hi there, how can we help?",
    // The AI's name, shown on its messages and in the header. Counselors show their own first name (or counselorName).
    aiName: "Admizz AI",
    counselorName: "Admizz counselor",
    // ONE line when the chat opens. "" = none.
    welcome: "Hi! I'm Admizz AI. Ask me anything about studying abroad.",
    startCard: { title: "Start a conversation", sub: "Ask us anything" },
    team: [{ initials: "A", color: "#31429C" }],
    agent: { name: "Admizz AI", initials: "AI" },
    online: true,
    onlineTitle: "Online",
    onlineSub: "",
    offlineTitle: "Away",
    offlineSub: "Leave a message and we'll reply as soon as we can",
    topicsTitle: "Popular topics",
    topics: [],
    link: null, // { label, sub, url }: one highlighted action under the topics, for example "Book a consultation"
    composerPlaceholder: "Write a message…",
    // A short soft sound when a team member's reply arrives (real connections only), with a mute button in the chat header that the
    // visitor's browser remembers. It plays only while the page is open and visible, and only after the visitor has clicked something,
    // because browsers block sound before that. enabled: false removes the sound and the button.
    sound: { enabled: true, muteLabel: "Mute notification sound", unmuteLabel: "Turn on notification sound" },
    // Short guidance so a visitor is never left wondering what to do next. Only used with a real connection (the demo transport
    // answers on its own). "{name}" becomes ", Sneha" when we know the name, and nothing when we do not. Set a text to "" to turn it off.
    guide: {
      // Right after the contact form (when the form comes first and no question was typed yet).
      afterDetails: "",
      // Tappable topics under that message (the same list as the home screen). false = none.
      topics: true,
      // Hint inside the message box while waiting for the first question.
      composerHint: "Ask your question here…",
      // There is no "after send" line any more: EdgeX sends the one holding message itself, so a site-set guide.afterSend is ignored.
    },
    // The short contact form that gives the team a way to reach the visitor (it becomes a lead).
    // when: "before" = ask first, and hold the visitor's message until the form is sent;
    //       "after"  = ask once, right after the first answer.
    // Each field can be hidden, and made required or optional, like the settings card in EdgeX.
    contact: {
      // Prefix for numbers typed without one (for example "+977"), because Chatwoot only accepts international numbers.
      defaultCountryCode: "",
      when: "after",
      introBefore: "Before we start, how can we reach you?",
      introAfter: "How can we reach you?",
      holdNote: "Add your details to send your message.",
      submit: "Send",
      name: { show: true, required: true },
      phone: { show: true, required: true },
      email: { show: true, required: false },
    },
    poweredBy: "Zunkiree",
    zIndex: 2147483000,
    transport: null, // null = the real transport when `connection` is set, otherwise the built-in mock
    // { inbox: "<public inbox id>", api: "<EdgeX origin>" }. `api` defaults to the origin this script was loaded from.
    connection: null,
    // Shown in the chat when a message could not be sent or the chat could not start.
    unavailableText: "We couldn't reach the team. Please try again.",
  };

  var STORAGE_KEY = "zk-chat:v2";
  var CONN_KEY = "zk-chat:v2:conn";
  var MUTE_KEY = "zk-chat:v2:mute";
  var EXPAND_KEY = "zk-chat:v2:expanded"; // "1" = the wide centred window over a blurred page, "0" = the normal corner window
  var KEEP_MS = 7 * 24 * 3600 * 1000; // a visitor's chat is kept in this browser for 7 days since they last used it
  var HISTORY_MAX = 50; // how many past messages are shown when a saved chat is reopened
  var FAST_POLL_MS = 1000; // right after the visitor sends: check every second for the first 30 s, so a reply shows as soon as it exists
  var POLL_MS = 5000; // how often a visitor checks for a counselor's reply while the page is visible
  var TYPING_MAX_MS = 45000; // the typing dots never stay longer than this, even if no answer ever comes
  var POLL_MAX_MS = 30000; // slowest it backs off to while the server is failing
  // The origin this script came from is EdgeX: the session endpoint lives there. Null when the script was not loaded by a tag.
  var SCRIPT_ORIGIN = "";
  try {
    if (document.currentScript && document.currentScript.src) SCRIPT_ORIGIN = new URL(document.currentScript.src).origin;
  } catch {
    /* no tag to read */
  }
  var EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  // ---------------------------------------------------------------- small helpers
  function merge(base, extra) {
    var out = {};
    var k;
    for (k in base) out[k] = base[k];
    for (k in extra || {}) {
      var v = extra[k];
      out[k] = v && typeof v === "object" && !Array.isArray(v) && base[k] && typeof base[k] === "object" && !Array.isArray(base[k]) ? merge(base[k], v) : v;
    }
    return out;
  }

  /** Builds an element. Text always goes in as text (never HTML), so visitor input cannot inject markup. */
  function el(tag, props, kids) {
    var node = document.createElement(tag);
    var k;
    for (k in props || {}) {
      var v = props[k];
      if (v == null || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k.slice(0, 2) === "on") node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? "" : v);
    }
    (kids || []).forEach(function (c) {
      if (c == null || c === false) return;
      node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    });
    return node;
  }

  function svg(paths, size, stroke, fill) {
    var ns = "http://www.w3.org/2000/svg";
    var s = document.createElementNS(ns, "svg");
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("width", size || 20);
    s.setAttribute("height", size || 20);
    s.setAttribute("aria-hidden", "true");
    s.setAttribute("fill", fill || "none");
    s.setAttribute("stroke", stroke || "currentColor");
    s.setAttribute("stroke-width", "2.2");
    s.setAttribute("stroke-linecap", "round");
    s.setAttribute("stroke-linejoin", "round");
    paths.forEach(function (d) {
      var p = document.createElementNS(ns, "path");
      p.setAttribute("d", d);
      s.appendChild(p);
    });
    return s;
  }

  var ICON = {
    chat: ["M12 3C6.5 3 2 6.8 2 11.5c0 2.5 1.3 4.7 3.4 6.3L4.6 22l4.4-2.2c1 .3 2 .4 3 .4 5.5 0 10-3.8 10-8.7S17.5 3 12 3z"],
    close: ["M6 6l12 12M18 6L6 18"],
    arrow: ["M5 12h14M13 6l6 6-6 6"],
    back: ["M15 5l-7 7 7 7"],
    home: ["M4 11l8-7 8 7v9H4z"],
    msgs: ["M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"],
    link: ["M7 3v4M17 3v4M3.5 9h17M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"],
    soundOn: ["M11 5L6 9H3v6h3l5 4V5z", "M15.5 8.5a5 5 0 0 1 0 7", "M18.5 6a9 9 0 0 1 0 12"],
    soundOff: ["M11 5L6 9H3v6h3l5 4V5z", "M16 9l5 6M21 9l-5 6"],
    expand: ["M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z", "M15 5v14"],
    collapse: ["M4 14h6v6", "M20 10h-6V4", "M14 10l7-7", "M3 21l7-7"],
  };

  /** The chat background: a soft wash plus a faint repeating pattern of study-abroad icons (built once). */
  var CHAT_BG = (function () {
    function icon(x, y, r, sc, d) {
      return '<g transform="translate(' + x + "," + y + ") rotate(" + r + ") scale(" + sc + ')">' + d.map(function (p) { return '<path d="' + p + '"/>'; }).join("") + "</g>";
    }
    var PLANE = ["M22 2L11 13", "M22 2l-7 20-4-9-9-4z"];
    var GLOBE = ["M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0", "M2 12h20", "M12 2a15 15 0 0 1 0 20", "M12 2a15 15 0 0 0 0 20"];
    var CAP = ["M22 10L12 5 2 10l10 5 10-5z", "M6 12v5c3 3 9 3 12 0v-5"];
    var BOOK = ["M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5v15z", "M20 17v5H6.5A2.5 2.5 0 0 1 4 19.5"];
    var PASS = ["M6 2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z", "M9 16h6", "M9 10a3 3 0 1 0 6 0a3 3 0 1 0-6 0"];
    var PLUS = ["M12 4v6M9 7h6"];
    var tile =
      '<svg xmlns="http://www.w3.org/2000/svg" width="260" height="260" fill="none" stroke="#001353" stroke-opacity=".08" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">' +
      icon(18, 20, -12, 1.2, PLANE) + icon(150, 14, 0, 1.1, GLOBE) + icon(86, 92, 8, 1.2, CAP) + icon(200, 110, -8, 1.1, BOOK) +
      icon(24, 160, 6, 1.1, PASS) + icon(130, 190, 14, 1.15, PLANE) + icon(214, 214, 0, 1, PLUS) + icon(70, 236, 0, 1, PLUS) + "</svg>";
    var wash = "radial-gradient(circle at 100% 0,rgba(253,237,34,.18),rgba(253,237,34,0) 260px),linear-gradient(180deg,#E9EEFC 0%,#F6F7FD 55%,#FFFDF0 100%)";
    return 'url("data:image/svg+xml,' + encodeURIComponent(tile) + '") 0 0/260px 260px repeat,' + wash;
  })();

  function clock(ts) {
    try {
      return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch {
      return "";
    }
  }

  /** Puts the visitor's name into a guidance text: "Thanks{name}!" becomes "Thanks, Sneha!" or "Thanks!". */
  function fill(text, name) {
    return String(text).replace("{name}", name ? ", " + name : "");
  }

  function uid() {
    return String(Date.now()) + Math.random().toString(36).slice(2, 7);
  }

  // ---------------------------------------------------------------- mock transport (prototype only)
  // Shape every transport must have:
  //   start(state, hooks)   called once; hooks = { agentTyping(bool), agentMessage({text, quick}) }
  //   send(text)            the visitor sent a message
  //   submitDetails(d)      the visitor shared { name, phone }
  function scriptedReply(text) {
    var t = text.toLowerCase();
    if (/\b(uk|united kingdom|britain|england)\b/.test(t)) {
      return { text: "Good choice. The UK is popular for postgraduate study. Which course are you thinking about, and when would you like to start?", quick: ["September intake", "January intake", "Not sure yet"] };
    }
    if (/\b(usa|us|america|united states)\b/.test(t)) {
      return { text: "Thanks for asking about the USA. Are you looking at a bachelor's or a master's, and do you have a subject in mind?", quick: ["Bachelor's", "Master's", "Not sure yet"] };
    }
    if (/canada|australia|new zealand|germany/.test(t)) {
      return { text: "Happy to help with that destination. Which level of study and which subject are you considering?", quick: ["Bachelor's", "Master's", "Not sure yet"] };
    }
    if (/scholarship|funding|fee/.test(t)) {
      return { text: "Scholarships and costs depend on the country, university and course. Tell us what you are aiming for and a counselor will walk you through the options.", quick: ["Study in the UK", "Study in the USA", "Another country"] };
    }
    if (/visa/.test(t)) {
      return { text: "We can help with visa questions. Which country are you applying for?", quick: ["UK", "USA", "Canada", "Australia"] };
    }
    return { text: "Thanks for your message. A counselor will take a look and reply here.", quick: [] };
  }

  function createMockTransport() {
    var hooks = null;
    function later(fn, ms) {
      return window.setTimeout(fn, ms);
    }
    return {
      start: function (state, h) {
        hooks = h;
      },
      send: function (text) {
        var reply = scriptedReply(text);
        later(function () { hooks.agentTyping(true); }, 350);
        later(function () {
          hooks.agentTyping(false);
          hooks.agentMessage(reply);
        }, 1700);
      },
      submitDetails: function () {
        // The prototype keeps the details on the page only.
      },
    };
  }

  // ---------------------------------------------------------------- remembering the chat in this browser
  // localStorage (shared by every tab, and kept after the browser closes), with an expiry so an old chat does not live forever.
  // A value saved by an older version in sessionStorage is still read once, so a visitor mid-chat is not cut off by an update.
  function readKept(key, legacyKey) {
    try {
      var v = JSON.parse(window.localStorage.getItem(key) || "null");
      if (v && typeof v === "object") {
        if (typeof v.expiresAt === "number" && v.expiresAt < Date.now()) {
          window.localStorage.removeItem(key);
          return null;
        }
        return v;
      }
    } catch {
      /* storage can be blocked or hold junk */
    }
    try {
      if (legacyKey) {
        var old = JSON.parse(window.sessionStorage.getItem(legacyKey) || "null");
        if (old && typeof old === "object") return old;
      }
    } catch {
      /* ignore */
    }
    return null;
  }
  function writeKept(key, value) {
    try {
      if (value) window.localStorage.setItem(key, JSON.stringify(Object.assign({}, value, { expiresAt: Date.now() + KEEP_MS })));
      else window.localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  }

  // ---------------------------------------------------------------- rich answers (cards and buttons from the AI)
  // The server already shrinks these, but this code never trusts what it is handed: only known types are drawn, every
  // value is checked and cut, and everything is drawn with text nodes (never HTML). Anything odd is skipped; the text still shows.
  function cut(v, max) {
    return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : "";
  }
  function httpsUrl(v) {
    var t = cut(v, 500);
    if (!t) return "";
    try {
      var u = new URL(t);
      return u.protocol === "https:" ? u.href : "";
    } catch {
      return "";
    }
  }
  function cleanLabels(list, max) {
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (a) {
      var label = a && typeof a === "object" ? cut(a.label, 60) : "";
      if (label && out.length < max) out.push({ label: label });
    });
    return out;
  }
  function cleanBlock(b) {
    if (!b || typeof b !== "object" || Array.isArray(b)) return null;
    if (b.type === "course_results") {
      var items = [];
      (Array.isArray(b.items) ? b.items : []).forEach(function (it) {
        var name = it && typeof it === "object" ? cut(it.name, 120) : "";
        if (!name || items.length >= 5) return;
        var item = { name: name, url: httpsUrl(it.url) };
        ["university", "city", "duration", "fee", "intakes", "ielts"].forEach(function (k) { item[k] = cut(it[k], 120); });
        items.push(item);
      });
      return items.length ? { type: b.type, title: cut(b.title, 120), subtitle: cut(b.subtitle, 120), items: items, actions: cleanLabels(b.actions, 4) } : null;
    }
    if (b.type === "university_card") {
      var name = cut(b.name, 120);
      var rows = [];
      (Array.isArray(b.rows) ? b.rows : []).forEach(function (r) {
        var label = r && typeof r === "object" ? cut(r.label, 60) : "";
        var value = r && typeof r === "object" ? cut(r.value, 300) : "";
        if (label && value && rows.length < 8) rows.push({ label: label, value: value });
      });
      return name && rows.length ? { type: b.type, title: cut(b.title, 120), subtitle: cut(b.subtitle, 120), name: name, city: cut(b.city, 120), rows: rows, url: httpsUrl(b.url), actions: cleanLabels(b.actions, 4) } : null;
    }
    if (b.type === "quick_chips") {
      var chips = cleanLabels(b.chips, 6);
      return chips.length ? { type: b.type, chips: chips } : null;
    }
    return cleanMore(b);
  }
  // The display-only types (Phase 2a). Same shapes the server sends; every value re-checked and cut, at most 8 entries each.
  function each(v, max, fn) {
    var out = [];
    (Array.isArray(v) ? v : []).forEach(function (x) {
      if (out.length >= max) return;
      var got = x && typeof x === "object" && !Array.isArray(x) ? fn(x) : null;
      if (got) out.push(got);
    });
    return out;
  }
  function cleanMore(b) {
    var base = { type: b.type, title: cut(b.title, 120), subtitle: cut(b.subtitle, 120), actions: cleanLabels(b.actions, 4) };
    if (b.type === "info_card") {
      base.heading = cut(b.heading, 120);
      base.rows = each(b.rows, 8, function (r) { var l = cut(r.label, 60), v = cut(r.value, 300); return l && v ? { label: l, value: v } : null; });
      return base.heading && base.rows.length ? base : null;
    }
    if (b.type === "comparison_table") {
      var cols = Array.isArray(b.columns) ? b.columns : [];
      base.columns = cols.map(function (c) { return typeof c === "string" ? cut(c, 60) : ""; });
      if (base.columns.length < 2 || base.columns.length > 3 || base.columns.some(function (c) { return !c; })) return null;
      base.rows = each(b.rows, 8, function (r) {
        var l = cut(r.label, 60);
        if (!l || !Array.isArray(r.values) || r.values.length !== base.columns.length) return null;
        if (r.values.some(function (v) { return typeof v !== "string"; })) return null;
        return { label: l, values: r.values.map(function (v) { return cut(v, 300); }) };
      });
      return base.rows.length ? base : null;
    }
    if (b.type === "checklist") {
      base.items = each(b.items, 8, function (it) { var l = cut(it.label, 120); return l ? { label: l, note: cut(it.note, 300) } : null; });
      return base.items.length ? base : null;
    }
    if (b.type === "timeline") {
      base.events = each(b.events, 8, function (e) { var w = cut(e.when, 60), t = cut(e.title, 120); return w && t ? { when: w, title: t, detail: cut(e.detail, 300) } : null; });
      return base.events.length ? base : null;
    }
    if (b.type === "stepper") {
      base.steps = each(b.steps, 8, function (st) { var t = cut(st.title, 120); return t ? { title: t, detail: cut(st.detail, 300) } : null; });
      return base.steps.length ? base : null;
    }
    if (b.type === "accordion") {
      base.items = each(b.items, 8, function (it) { var t = cut(it.title, 120), d = cut(it.detail, 1000); return t && d ? { title: t, summary: cut(it.summary, 300), detail: d } : null; });
      return base.items.length ? base : null;
    }
    if (b.type === "match_cards") {
      var tiers = { strong: 1, good: 1, possible: 1, needs_review: 1 };
      var statuses = { pass: 1, partial: 1, fail: 1, info: 1 };
      base.items = each(b.items, 8, function (it) {
        var l = cut(it.label, 120), tl = cut(it.tierLabel, 60);
        if (!l || !tl || typeof it.tier !== "string" || !tiers.hasOwnProperty(it.tier)) return null;
        return { label: l, tier: it.tier, tierLabel: tl, reasons: each(it.reasons, 8, function (r) {
          var t = cut(r.text, 300);
          return t ? { text: t, status: typeof r.status === "string" && statuses.hasOwnProperty(r.status) ? r.status : "info" } : null;
        }) };
      });
      return base.items.length ? base : null;
    }
    if (b.type === "eligibility_meter") {
      base.verdict = cut(b.verdict, 300);
      base.checks = each(b.checks, 8, function (c) { var l = cut(c.label, 60); return l && typeof c.ok === "boolean" ? { label: l, ok: c.ok, detail: cut(c.detail, 300) } : null; });
      return base.verdict && base.checks.length ? base : null;
    }
    if (b.type === "journey_cards") {
      base.tiles = each(b.tiles, 6, function (t) { var ti = cut(t.title, 60), d = cut(t.description, 160); return ti && d ? { title: ti, description: d } : null; });
      return base.tiles.length >= 2 ? base : null;
    }
    if (b.type === "choice_cards") {
      base.multi = b.multi === true;
      base.options = each(b.options, 8, function (o) { var l = cut(o.label, 60); return l ? { label: l, hint: cut(o.hint, 120) } : null; });
      return base.options.length ? base : null;
    }
    if (b.type === "profile_summary") {
      base.welcomeBack = b.welcomeBack === true;
      base.rows = each(b.rows, 8, function (r) { var l = cut(r.label, 60), v = cut(r.value, 300); return l && v ? { label: l, value: v } : null; });
      base.missing = (Array.isArray(b.missing) ? b.missing : []).map(function (m) { return cut(m, 60); }).filter(Boolean).slice(0, 6);
      return base.rows.length ? base : null;
    }
    if (b.type === "lead_form") return { type: "lead_form" }; // only a signal: the widget opens its own details card
    if (b.type === "range_slider") {
      var rn = function (v) { return typeof v === "number" && isFinite(v) && Math.abs(v) < 1e12 ? v : null; };
      var lo = rn(b.min), hi = rn(b.max), stp = rn(b.step), un = cut(b.unit, 8), val = rn(b.value);
      if (lo === null || hi === null || stp === null || !un || !(lo < hi) || !(stp > 0) || (hi - lo) / stp > 100000) return null;
      base.min = lo; base.max = hi; base.step = stp; base.unit = un;
      base.value = Math.min(hi, Math.max(lo, val === null ? (lo + hi) / 2 : val));
      return base;
    }
    if (b.type === "cost_calculator") {
      base.currency = cut(b.currency, 8);
      base.note = cut(b.note, 300);
      base.parts = each(b.parts, 8, function (p) { var l = cut(p.label, 60); return l && typeof p.value === "number" && isFinite(p.value) && Math.abs(p.value) < 1e12 ? { label: l, value: p.value } : null; });
      return base.currency && base.parts.length ? base : null;
    }
    return null;
  }
  /** At most 5 valid blocks out of whatever arrived (a message with no or broken blocks gives an empty list). */
  function cleanBlocks(raw) {
    var out = [];
    (Array.isArray(raw) ? raw : []).forEach(function (b) {
      var c = cleanBlock(b);
      if (c && out.length < 5) out.push(c);
    });
    return out;
  }

  /** A counselor's attachments (Chatwoot's data_url / thumb_url, or an already cleaned file): https links only, at most 5, names cut. */
  function cleanFiles(raw) {
    var out = [];
    (Array.isArray(raw) ? raw : []).forEach(function (a) {
      if (!a || typeof a !== "object" || out.length >= 5) return;
      var url = httpsUrl(a.url || a.data_url);
      if (!url) return;
      var thumb = httpsUrl(a.thumb || a.thumb_url);
      var kind = (a.kind || a.file_type) === "image" ? "image" : "file";
      var name = cut(a.name || a.file_name, 80);
      if (!name) {
        try { name = decodeURIComponent(new URL(url).pathname.split("/").pop() || ""); } catch { name = ""; }
        name = cut(name, 80) || "File";
      }
      out.push({ kind: kind, url: url, thumb: thumb, name: name });
    });
    return out;
  }

  // ---------------------------------------------------------------- real transport (Chatwoot API inbox, signed by EdgeX)
  /** Chatwoot only accepts international numbers ("+97798..."). Returns "" when we cannot make one. */
  function toE164(raw, defaultCode) {
    var d = String(raw || "").replace(/[^\d+]/g, "");
    if (!d) return "";
    if (d.indexOf("00") === 0) d = "+" + d.slice(2);
    if (d.charAt(0) !== "+" && defaultCode) d = defaultCode + d.replace(/^0+/, "");
    return /^\+[1-9]\d{6,14}$/.test(d) ? d : "";
  }

  // The country-code choices for a WhatsApp number (Nepal first: the default), then "Other" where the visitor types +code.
  var COUNTRY_CODES = [
    ["+977", "Nepal"], ["+91", "India"], ["+880", "Bangladesh"], ["+94", "Sri Lanka"], ["+92", "Pakistan"], ["+971", "UAE"],
    ["+974", "Qatar"], ["+966", "Saudi Arabia"], ["+61", "Australia"], ["+44", "UK"], ["+1", "USA"], ["+1", "Canada"],
  ];

  /**
   * Turns what the visitor typed into an international number: the chosen (or typed) country code plus the national number
   * (a leading 0 dropped), or a number typed with its own "+" / "00". Returns "" when it cannot be a real number:
   * the national part must be 6 to 12 digits and the whole number at most 15 digits (E.164).
   */
  function buildE164(code, raw) {
    var typed = String(raw || "").replace(/[^\d+]/g, "");
    if (typed.indexOf("00") === 0) typed = "+" + typed.slice(2);
    if (typed.charAt(0) === "+") return /^\+[1-9]\d{6,14}$/.test(typed) ? typed : "";
    var c = String(code || "").replace(/[^\d]/g, "");
    var national = typed.replace(/\D/g, "").replace(/^0+/, "");
    if (!c || c.length > 4 || c.charAt(0) === "0") return "";
    if (national.length < 6 || national.length > 12 || c.length + national.length > 15) return "";
    return "+" + c + national;
  }

  /** A country-code select (default +977, or the site's defaultCountryCode when listed) with the number box next to it. */
  function phoneField(defaultCode, placeholder, onEnter) {
    var start = 0;
    COUNTRY_CODES.forEach(function (c, i) { if (c[0] === defaultCode && start === 0 && i > 0) start = i; });
    var select = el("select", { class: "cc", "aria-label": "Country code" }, COUNTRY_CODES.map(function (c, i) {
      return el("option", { value: String(i), text: c[1] + " (" + c[0] + ")", selected: i === start });
    }).concat([el("option", { value: "other", text: "Other: type +code" })]));
    var other = el("input", { type: "text", class: "cc-other", inputmode: "tel", "aria-label": "Country code, for example +49", placeholder: "+code", maxlength: "5", style: "display:none" });
    var number = el("input", { type: "tel", autocomplete: "tel-national", "aria-label": "WhatsApp number", placeholder: placeholder || "WhatsApp number", maxlength: "20" });
    select.addEventListener("change", function () { other.style.display = select.value === "other" ? "" : "none"; });
    if (onEnter) number.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); onEnter(); } });
    function read() {
      var code = select.value === "other" ? other.value : COUNTRY_CODES[Number(select.value)][0];
      return buildE164(code, number.value);
    }
    return { node: el("div", { class: "phone" }, [el("div", { class: "phone-row" }, [select, number]), other]), input: number, read: read };
  }

  function createChatwootTransport(cfg) {
    var conn = cfg.connection;
    var api = String(conn.api || SCRIPT_ORIGIN || "").replace(/\/+$/, "");
    var hooks = null;
    var state = null;
    var saved = null; // { base, identifier, hash, sourceId, convId, lastId }
    var opening = null;
    var timer = null;
    var delay = POLL_MS;
    var fastUntil = 0; // right after the visitor sends, check every 2s so the first reply shows quickly
    var activeUntil = 0; // for 2 minutes after sending, keep checking even if the page is in the background

    function connKey() {
      return CONN_KEY + ":" + conn.inbox;
    }
    function load() {
      var v = readKept(connKey(), CONN_KEY);
      return v && v.inbox === conn.inbox && v.convId && v.sourceId && v.hash ? v : null;
    }
    function store() {
      writeKept(connKey(), saved);
      try {
        if (!saved) window.sessionStorage.removeItem(CONN_KEY);
      } catch {
        /* ignore */
      }
    }

    function request(method, url, body) {
      return fetch(url, {
        method: method,
        mode: "cors",
        credentials: "omit",
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      }).then(function (res) {
        return res.json().catch(function () { return null; }).then(function (data) {
          if (!res.ok) {
            var err = new Error("HTTP " + res.status);
            err.status = res.status;
            throw err;
          }
          return data;
        });
      });
    }
    function chatwootPath(base, rest) {
      return base + "/public/api/v1/inboxes/" + encodeURIComponent(conn.inbox) + rest;
    }

    /** Ask EdgeX for a signed visitor id, then create the contact and the conversation in Chatwoot. */
    function openSession() {
      var visitor = (state && state.visitor) || {};
      var phone = toE164(visitor.phone, cfg.contact.defaultCountryCode);
      return request("POST", api + "/api/public/chat/session", { inbox: conn.inbox }).then(function (res) {
        var s = res && res.data;
        if (!s || !s.identifier || !s.identifierHash || !s.chatwootBaseUrl) throw new Error("bad session");
        // Older servers do not send "online": only a real true/false changes the header (office hours, see ai-reply/office-hours.ts).
        if (typeof s.online === "boolean" && hooks && hooks.online) hooks.online(s.online);
        var base = String(s.chatwootBaseUrl).replace(/\/+$/, "");
        function createContact(withPhone) {
          var body = { identifier: s.identifier, identifier_hash: s.identifierHash };
          if (visitor.name) body.name = visitor.name;
          if (visitor.email) body.email = visitor.email;
          if (withPhone && phone) body.phone_number = phone;
          else if (visitor.phone) body.custom_attributes = { whatsapp_as_typed: visitor.phone };
          return request("POST", chatwootPath(base, "/contacts"), body);
        }
        // A phone number Chatwoot rejects must not stop the chat: retry once without it, keeping what was typed.
        return createContact(true)
          .catch(function (err) {
            if (err.status === 422 && phone) return createContact(false);
            throw err;
          })
          .then(function (contact) {
            return request("POST", chatwootPath(base, "/contacts/" + encodeURIComponent(contact.source_id) + "/conversations"), { identifier_hash: s.identifierHash }).then(function (conv) {
              saved = { inbox: conn.inbox, base: base, identifier: s.identifier, hash: s.identifierHash, sourceId: contact.source_id, convId: conv.id, lastId: 0 };
              store();
            });
          });
      });
    }

    function ready() {
      if (saved) return Promise.resolve();
      if (!opening) {
        opening = openSession().then(
          function () { opening = null; },
          function (err) { opening = null; throw err; }
        );
      }
      return opening;
    }

    function messagesPath() {
      return chatwootPath(saved.base, "/contacts/" + encodeURIComponent(saved.sourceId) + "/conversations/" + encodeURIComponent(saved.convId) + "/messages");
    }

    /** A message that could not be sent keeps its words (the widget offers "Try again"); anything else just says so. */
    function fail(text) {
      if (text && hooks.sendFailed) hooks.sendFailed(text);
      else hooks.notice(cfg.unavailableText);
    }

    /** What the visitor sees for one reply: its words, its cards, and any attachments (a picture or file with no words still shows). */
    function agentPayload(m) {
      var attrs = m.content_attributes && typeof m.content_attributes === "object" ? m.content_attributes : null;
      var blocks = attrs ? cleanBlocks(attrs.zk_blocks) : [];
      // With cards, show only the answer's own words above them (the stored text also repeats what the cards say).
      var text = blocks.length && attrs && typeof attrs.zk_text === "string" ? attrs.zk_text : m.content || "";
      var files = cleanFiles(m.attachments);
      var out = { text: text };
      // EdgeX marks its own AI messages (zk_ai); the widget never guesses from the words. Everything else is a person.
      if (attrs && attrs.zk_ai === true) out.ai = true;
      else {
        // The counselor's name comes only from EdgeX (zk_sender). Chatwoot's own `sender` is ignored: every reply may go out under one shared token.
        var sender = attrs && typeof attrs.zk_sender === "string" ? cut(attrs.zk_sender, 40) : "";
        if (sender) out.sender = sender.split(/\s+/)[0];
      }
      if (attrs && attrs.zk_ask === "whatsapp") out.ask = "whatsapp";
      if (blocks.length) out.blocks = blocks;
      if (files.length) out.files = files;
      return out;
    }
    function hasAnything(m) {
      return Boolean(m.content) || (Array.isArray(m.attachments) && m.attachments.length > 0);
    }

    function post(text, retried) {
      return ready()
        .then(function () { return request("POST", messagesPath(), { content: text, identifier_hash: saved.hash }); })
        .then(function () {
          fastUntil = Date.now() + 30000;
          activeUntil = Date.now() + 120000;
          if (timer) { window.clearTimeout(timer); timer = null; }
          schedule(FAST_POLL_MS);
          if (hooks.sent) hooks.sent();
        })
        .catch(function (err) {
          // A signature Chatwoot no longer accepts: start a fresh session once, then try again.
          if (err.status === 401 && !retried) {
            saved = null;
            store();
            return post(text, true);
          }
          fail(text);
        });
    }

    function poll() {
      timer = null;
      if (!saved) return;
      if (document.visibilityState === "hidden" && Date.now() > activeUntil) return schedule(delay);
      request("GET", messagesPath() + "?identifier_hash=" + encodeURIComponent(saved.hash))
        .then(function (list) {
          delay = POLL_MS;
          (Array.isArray(list) ? list : [])
            .filter(function (m) { return m.message_type === 1 && m.id > saved.lastId && hasAnything(m); })
            .sort(function (a, b) { return a.id - b.id; })
            .forEach(function (m) {
              saved.lastId = m.id;
              hooks.agentMessage(agentPayload(m));
            });
          store();
        })
        .catch(function () { delay = Math.min(delay * 2, POLL_MAX_MS); })
        .then(function () {
          var now = Date.now();
          schedule(delay > POLL_MS ? delay : now < fastUntil ? FAST_POLL_MS : document.visibilityState === "hidden" ? 15000 : delay);
        });
    }
    function schedule(ms) {
      if (timer || !saved) return;
      timer = window.setTimeout(poll, ms);
    }

    /** A saved chat (reload, or a new tab): fetch it once and show BOTH sides in order, the last HISTORY_MAX messages, then poll from the newest id. */
    function loadHistory() {
      return request("GET", messagesPath() + "?identifier_hash=" + encodeURIComponent(saved.hash)).then(function (list) {
        var all = (Array.isArray(list) ? list : [])
          .filter(function (m) { return (m.message_type === 0 || m.message_type === 1) && m.private !== true && typeof m.id === "number"; })
          .sort(function (a, b) { return a.id - b.id; });
        all.forEach(function (m) { if (m.message_type === 1 && m.id > saved.lastId) saved.lastId = m.id; });
        var items = [];
        all.slice(-HISTORY_MAX).forEach(function (m) {
          var ts = typeof m.created_at === "number" ? m.created_at * 1000 : Date.now();
          if (m.message_type === 0) {
            var mine = typeof m.content === "string" ? m.content.trim() : "";
            if (mine) items.push({ from: "visitor", text: mine, ts: ts });
          } else if (hasAnything(m)) {
            var p = agentPayload(m);
            p.from = "agent";
            p.ts = ts;
            delete p.ask; // a question from the past is not asked again
            if (p.text || p.blocks || p.files) items.push(p);
          }
        });
        store();
        if (items.length && hooks.history) hooks.history(items);
      });
    }

    var statusAsked = false;
    return {
      start: function (st, h) {
        state = st;
        hooks = h;
        saved = load();
        if (!saved) return;
        // a visitor who reloaded the page, or opened a new tab, keeps their conversation
        loadHistory().catch(function () { /* the saved copy stays; polling carries on */ }).then(function () { schedule(POLL_MS); });
      },
      /** Is the team in? Asked once when the bubble first opens, before anything is sent: no contact or chat is created. Failure keeps the default. */
      checkStatus: function () {
        if (statusAsked) return;
        statusAsked = true;
        request("GET", api + "/api/public/chat/status?inbox=" + encodeURIComponent(conn.inbox))
          .then(function (res) {
            var d = res && res.data;
            if (d && typeof d.online === "boolean" && hooks && hooks.online) hooks.online(d.online);
          })
          .catch(function () { /* keep the configured default */ });
      },
      send: function (text) {
        post(text, false);
      },
      submitDetails: function (d) {
        if (!saved) return; // the details are used when the first message creates the contact
        var body = { identifier: saved.identifier, identifier_hash: saved.hash };
        if (d.name) body.name = d.name;
        if (d.email) body.email = d.email;
        var phone = toE164(d.phone, cfg.contact.defaultCountryCode);
        if (phone) body.phone_number = phone;
        if (!body.name && !body.email && !body.phone_number) return;
        // Saved one field at a time as the visitor answers, so someone who stops after their name still counts. No chat message about it.
        request("PATCH", chatwootPath(saved.base, "/contacts/" + encodeURIComponent(saved.sourceId)), body).catch(function () { /* they can still chat; EdgeX learns the details from the next message */ });
      },
    };
  }

  // ---------------------------------------------------------------- styles
  function styles(cfg) {
    var b = cfg.brand;
    return [
      ":host{all:initial}",
      "*{box-sizing:border-box;margin:0;padding:0}",
      ".zk{--primary:" + b.primary + ";--primary2:" + b.primaryDark + ";--accent:" + b.accent + ";--ink:#1B2235;--mute:#5C7189;--line:#E6E9F5;--soft:#F6F7FD;--green:#22C55E;",
      "  font-family:var(--font-montserrat,Montserrat),'Helvetica Neue',Arial,sans-serif;color:var(--ink);font-size:14px;line-height:1.45;-webkit-font-smoothing:antialiased}",
      "button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;text-align:inherit}",
      "button:focus-visible,a:focus-visible,textarea:focus-visible,input:focus-visible{outline:3px solid #7C8CFF;outline-offset:2px}",
      // launcher
      ".launcher{position:fixed;right:24px;bottom:var(--chat-bubble-bottom,24px);width:60px;height:60px;border-radius:50%;background:var(--accent);color:var(--primary);",
      "  display:flex;align-items:center;justify-content:center;z-index:" + cfg.zIndex + ";box-shadow:0 10px 26px rgba(0,19,83,.26),0 2px 6px rgba(0,19,83,.14);transition:transform .18s ease,box-shadow .18s ease}",
      ".launcher:hover{transform:translateY(-3px)}",
      ".launcher .ico-x{display:none}.zk.open .launcher .ico-chat{display:none}.zk.open .launcher .ico-x{display:block}",
      ".badge{position:absolute;top:-2px;right:-2px;width:14px;height:14px;border-radius:50%;background:#EF4444;border:2px solid #fff;display:none}.badge.on{display:block}",
      // panel
      ".panel{position:fixed;right:24px;bottom:var(--chat-window-bottom,100px);width:384px;height:min(640px,calc(100vh - var(--chat-window-bottom,100px) - 16px));",
      "  background:#fff;border-radius:26px;overflow:hidden;display:flex;flex-direction:column;z-index:" + cfg.zIndex + ";",
      "  box-shadow:0 26px 60px rgba(0,19,83,.28),0 4px 14px rgba(0,19,83,.12);opacity:0;visibility:hidden;transform:translateY(14px) scale(.98);transform-origin:bottom right;",
      "  transition:opacity .2s ease,transform .22s ease,width .22s ease,height .22s ease,bottom .22s ease,right .22s ease,visibility 0s linear .22s}",
      ".zk.open .panel{opacity:1;visibility:visible;transform:none;transition:opacity .2s ease,transform .22s ease,width .22s ease,height .22s ease,bottom .22s ease,right .22s ease}",
      // expanded: a wide window centred near the bottom of the screen, with the page blurred behind it
      ".zk.expanded .panel{left:50%;right:auto;bottom:24px;width:min(900px,calc(100vw - 48px));height:min(620px,calc(100vh - 48px));transform:translate(-50%,14px) scale(.98);transform-origin:bottom center}",
      ".zk.expanded.open .panel{transform:translateX(-50%)}",
      ".backdrop{position:fixed;inset:0;background:rgba(0,19,83,.18);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);z-index:" + cfg.zIndex + ";opacity:0;visibility:hidden;transition:opacity .2s ease,visibility 0s linear .2s}",
      ".zk.expanded.open .backdrop{opacity:1;visibility:visible;transition:opacity .2s ease}",
      // the round bubble would sit on top of the send button in the wide window, so it is hidden while expanded and open (the header has its own close button)
      ".zk.expanded.open .launcher{display:none}",
      ".tbtns{display:flex;align-items:center;gap:8px}",
      // in the wide window the empty space on the home screen and the Messages list gets the same study-icon background as the chat (small window and phones keep their look)
      "@media (min-width:668px){.zk.expanded .panel{background:" + CHAT_BG + "}.zk.expanded .list{background:transparent}.zk.expanded .linkrow{background:#fff;box-shadow:0 0 0 1px #E6E9F5}.zk.expanded .linkrow:hover{background:#F6F7FD}",
      // wide window, home screen: the hero keeps its normal size; the extra height is shared evenly between the space above "Popular topics", between the chips and the link row, and under the link row (auto margins), the start card stays on the hero edge
      ".zk.expanded .home{display:flex;flex-direction:column;padding-bottom:0}.zk.expanded .home>*{flex:none}.zk.expanded .home .sec{margin-top:auto}.zk.expanded .home .linkrow{margin-top:auto;margin-bottom:auto}}",
      // phones: the panel is already full screen, so there is no expand button and the expanded class changes nothing (these rules come last and win)
      "@media (max-width:667px){.panel,.zk.expanded .panel,.zk.expanded.open .panel{right:0;left:0;top:0;bottom:0;width:100%;height:100%;border-radius:0;transform:none}.zk.open .launcher{display:none}.xpand,.backdrop{display:none!important}}",
      "@media (prefers-reduced-motion:reduce){.panel,.zk.open .panel,.launcher,.backdrop,.zk.expanded.open .backdrop{transition:none}.typing i{animation:none}}",
      // home
      ".hero{background:linear-gradient(160deg,var(--primary) 0%,var(--primary2) 100%);color:#fff;padding:20px 22px 66px;position:relative;overflow:hidden;flex:none}",
      ".hero:after{content:'';position:absolute;right:-60px;top:-50px;width:200px;height:200px;border-radius:50%;background:radial-gradient(circle,rgba(253,237,34,.20),rgba(253,237,34,0) 68%);pointer-events:none}",
      ".hero>*{position:relative;z-index:1}",
      ".top{display:flex;align-items:center;justify-content:space-between;margin-bottom:22px;min-height:30px}",
      ".top img{height:26px;display:block;max-width:60%}.top .name{font-weight:700;font-size:16px}",
      ".xbtn{width:32px;height:32px;border-radius:50%;background:rgba(255,255,255,.16);color:#fff;display:flex;align-items:center;justify-content:center}.xbtn:hover{background:rgba(255,255,255,.26)}",
      ".hero h2{font-size:26px;line-height:1.15;font-weight:700;letter-spacing:-.2px}",
      ".team{display:flex;align-items:center;gap:10px;margin-top:16px}",
      ".stack{display:flex}.stack span{width:30px;height:30px;border-radius:50%;border:2px solid var(--primary);margin-left:-8px;font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;color:#fff}.stack span:first-child{margin-left:0}",
      ".team small{font-size:12px;line-height:1.3;color:rgba(255,255,255,.9)}.team small b{display:block;font-weight:600}",
      ".dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--green);margin-right:6px;vertical-align:middle}.dot.off{background:#9AA3B5}",
      ".home{flex:1;overflow-y:auto;padding:0 16px 8px;margin-top:-40px;position:relative;z-index:2}",
      ".start{width:100%;background:#fff;border-radius:18px;padding:16px 18px;display:flex;align-items:center;justify-content:space-between;gap:12px;box-shadow:0 10px 28px rgba(0,19,83,.14),0 0 0 1px rgba(0,19,83,.05);transition:transform .15s ease,box-shadow .15s ease}",
      ".start:hover{transform:translateY(-2px);box-shadow:0 14px 32px rgba(0,19,83,.18),0 0 0 1px rgba(0,19,83,.06)}",
      ".start b{display:block;font-size:15.5px}.start .sub{display:block;font-size:12.5px;color:var(--mute)}",
      ".arrow{width:38px;height:38px;border-radius:50%;background:var(--primary);color:var(--accent);display:flex;align-items:center;justify-content:center;flex:none}",
      ".sec{font-size:11.5px;font-weight:700;letter-spacing:.7px;text-transform:uppercase;color:var(--mute);margin:18px 4px 9px}",
      ".chips{display:flex;flex-wrap:wrap;gap:8px}",
      ".chip{font-size:12.5px;font-weight:600;color:var(--primary);background:#fff;border:1.5px solid #DADFF3;border-radius:99px;padding:7px 13px;transition:background .15s,border-color .15s}.chip:hover{background:var(--soft);border-color:#B9C2EE}",
      ".linkrow{margin-top:14px;display:flex;align-items:center;gap:12px;background:var(--soft);border-radius:14px;padding:11px 13px;text-decoration:none;color:inherit;transition:background .15s}.linkrow:hover{background:#EEF0FB}",
      ".linkrow i{width:34px;height:34px;border-radius:10px;background:var(--accent);color:var(--primary);display:flex;align-items:center;justify-content:center;flex:none}",
      ".linkrow b{display:block;font-size:13.5px}.linkrow small{font-size:11.5px;color:var(--mute)}",
      // bottom nav + footer
      ".nav{display:flex;border-top:1px solid var(--line);background:#fff;flex:none}",
      ".nav button{flex:1;padding:9px 0 6px;text-align:center;font-size:11px;font-weight:600;color:#8B94A8;display:flex;flex-direction:column;align-items:center;gap:2px}.nav button.on{color:var(--primary)}",
      ".pw{text-align:center;font-size:10.5px;color:#9AA3B5;padding:0 0 9px;background:#fff;flex:none}",
      // messages list tab
      ".list{flex:1;overflow-y:auto;padding:20px 16px;background:#fff}",
      ".list h3{font-size:20px;font-weight:700;color:var(--ink);margin:2px 4px 14px}",
      ".convo{width:100%;display:flex;align-items:center;gap:12px;background:var(--soft);border-radius:16px;padding:13px 14px}.convo:hover{background:#EEF0FB}",
      ".av{width:38px;height:38px;border-radius:50%;background:var(--accent);color:var(--primary);font-weight:800;font-size:13px;display:flex;align-items:center;justify-content:center;flex:none;position:relative}",
      ".av.on:after{content:'';position:absolute;right:-1px;bottom:-1px;width:11px;height:11px;border-radius:50%;background:var(--green);border:2px solid #fff}",
      ".convo b{display:block;font-size:13.5px}.convo small{display:block;font-size:12px;color:var(--mute);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:230px}",
      ".empty{text-align:center;color:var(--mute);padding:40px 20px}.empty b{display:block;color:var(--ink);font-size:15px;margin-bottom:4px}",
      ".btn{display:inline-block;margin-top:14px;background:var(--primary);color:#fff;font-weight:700;font-size:13px;padding:10px 18px;border-radius:99px}",
      // chat
      ".bar{background:linear-gradient(160deg,var(--primary),var(--primary2));color:#fff;padding:14px 14px 14px 10px;display:flex;align-items:center;gap:8px;flex:none}",
      ".bar .iconbtn{width:34px;height:34px;border-radius:50%;display:flex;align-items:center;justify-content:center;color:#fff}.bar .iconbtn:hover{background:rgba(255,255,255,.16)}",
      ".bar .av{border:2px solid rgba(255,255,255,.0)}.bar .av.on:after{border-color:var(--primary)}",
      ".bar b{display:block;font-size:14.5px}.bar small{font-size:11.5px;opacity:.88}.bar .grow{flex:1;min-width:0}",
      ".msgs{flex:1;overflow-y:auto;background:" + CHAT_BG + ";padding:16px 14px;display:flex;flex-direction:column;gap:10px;scroll-behavior:smooth}",
      ".day{align-self:center;font-size:11px;color:#8B94A8;font-weight:600}",
      ".row{display:flex;align-items:flex-end;gap:8px}.row.v{justify-content:flex-end}",
      ".row .av{width:26px;height:26px;font-size:10.5px}",
      ".m{max-width:78%;font-size:13.5px;line-height:1.42;padding:10px 13px;border-radius:18px;white-space:pre-wrap;overflow-wrap:anywhere}",
      ".m.a{background:#fff;color:var(--ink);border-bottom-left-radius:6px;box-shadow:0 1px 3px rgba(0,19,83,.08)}",
      ".m.v{background:var(--primary);color:#fff;border-bottom-right-radius:6px}",
      ".meta{font-size:10.5px;color:#8B94A8;margin:-4px 4px 0 34px}.meta.v{margin:-4px 4px 0 0;align-self:flex-end}",
      ".typing{display:inline-flex;gap:4px;background:#fff;border-radius:16px;border-bottom-left-radius:6px;padding:12px 14px;box-shadow:0 1px 3px rgba(0,19,83,.08);margin-left:34px;align-self:flex-start}",
      ".typing i{width:6px;height:6px;border-radius:50%;background:#9AA3B5;display:block;animation:zkb 1.2s infinite ease-in-out}.typing i:nth-child(2){animation-delay:.15s}.typing i:nth-child(3){animation-delay:.3s}",
      "@keyframes zkb{0%,60%,100%{transform:translateY(0);opacity:.5}30%{transform:translateY(-4px);opacity:1}}",
      ".qr{display:flex;gap:7px;flex-wrap:wrap;margin-left:34px}.qr button{font-size:12px;font-weight:600;color:var(--primary);background:#fff;border:1.5px solid #CFD6F2;border-radius:99px;padding:6px 12px}.qr button:hover{background:#F0F2FE}",
      ".zkc{background:#fff;border-radius:16px;border-bottom-left-radius:6px;padding:12px 14px;box-shadow:0 1px 3px rgba(0,19,83,.08);margin-left:34px;max-width:calc(100% - 34px);align-self:flex-start;display:flex;flex-direction:column;gap:6px}",
      ".zkc-t{font-size:13.5px;color:var(--primary)}.zkc-s{font-size:11.5px;color:var(--mute)}",
      ".zkc-l{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}.zkc-l li{display:flex;flex-direction:column;gap:2px;border-top:1px solid var(--line);padding-top:7px}.zkc-l li:first-child{border-top:0;padding-top:0}",
      ".zkc-l li b{font-size:13px}.zkc-l li span{font-size:12px;color:var(--mute)}",
      ".zkc-d{display:grid;grid-template-columns:auto 1fr;gap:3px 10px;margin:0;font-size:12.5px}.zkc-d dt{font-weight:700;color:var(--mute)}.zkc-d dd{margin:0;overflow-wrap:anywhere}",
      ".zkc-sc{overflow-x:auto;max-width:100%}.zkc-tb{border-collapse:collapse;font-size:12px;width:100%}.zkc-tb th,.zkc-tb td{text-align:left;padding:5px 8px;border-top:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere}.zkc-tb thead th{border-top:0;color:var(--mute)}.zkc-tot th,.zkc-tot td{font-weight:700}",
      ".zkc-ac{border-top:1px solid var(--line);padding-top:6px;font-size:12.5px}.zkc-ac summary{cursor:pointer;font-weight:700}.zkc-ac p{margin:4px 0 0;overflow-wrap:anywhere}.zkc-m{border-top:1px solid var(--line);padding-top:7px;display:flex;flex-direction:column;gap:2px}.zkc-ol{list-style:decimal;padding-left:18px}.zkc-ol li{border-top:0;padding-top:0}",
      ".zk-link{font-size:12px;font-weight:700;color:var(--primary);text-decoration:underline}",
      ".zk-tiles{display:flex;flex-direction:column;gap:7px}",
      ".zk-slider{display:flex;flex-direction:column;gap:8px}.zk-val{font-size:15px;font-weight:700;color:var(--primary)}.zk-range{width:100%;accent-color:var(--primary)}.zk-send{align-self:flex-start;font-size:12.5px;font-weight:600;color:#fff;background:var(--primary);border:0;border-radius:99px;padding:7px 16px}.zk-send:disabled{opacity:.6}",
      ".zk-tile{display:flex;flex-direction:column;gap:2px;width:100%;background:#fff;border:1.5px solid #DADFF3;border-radius:12px;padding:9px 12px;text-align:left;transition:background .15s,border-color .15s}.zk-tile:hover{background:var(--soft);border-color:#B9C2EE}.zk-tile b{font-size:13px;color:var(--primary)}.zk-tile span{font-size:12px;color:var(--mute)}",
      ".zk-img{display:block;align-self:flex-start;margin:0 0 6px 38px;max-width:220px}.zk-img img{display:block;max-width:100%;max-height:200px;border-radius:12px;border:1px solid var(--line)}",
      ".zk-file{display:block;align-self:flex-start;margin:0 0 6px 38px;overflow-wrap:anywhere}",
      ".m .retry{display:block;margin-top:8px;background:var(--primary);color:#fff;font-weight:700;font-size:12px;border-radius:99px;padding:6px 14px}",
      ".zk-acts{display:flex;gap:7px;flex-wrap:wrap;margin-top:2px}.zk-acts button{font-size:12px;font-weight:600;color:var(--primary);background:#fff;border:1.5px solid #CFD6F2;border-radius:99px;padding:6px 12px}.zk-acts button:hover{background:#F0F2FE}",
      ".card{background:#fff;border-radius:18px;border-bottom-left-radius:6px;padding:14px;box-shadow:0 1px 3px rgba(0,19,83,.08);max-width:88%}",
      ".card p{font-size:13px;margin-bottom:10px}.card label{display:block;font-size:11.5px;font-weight:600;color:var(--mute);margin:8px 0 4px}",
      ".card input{width:100%;font:inherit;font-size:13.5px;border:1.5px solid #DADFF3;border-radius:10px;padding:9px 11px;background:#fff;color:var(--ink)}",
      ".card .go{margin-top:12px;width:100%;background:var(--primary);color:#fff;font-weight:700;border-radius:10px;padding:10px;text-align:center}",
      ".card .err{color:#B42318;font-size:11.5px;margin-top:6px}",
      ".phone-row{display:flex;gap:6px}.phone-row select{font:inherit;font-size:13px;border:1.5px solid #DADFF3;border-radius:10px;padding:9px 6px;background:#fff;color:var(--ink);max-width:46%}.phone-row input{flex:1;min-width:0}.cc-other{margin-top:6px}",
      ".askbox{min-width:210px}.askrow{display:flex;align-items:center;gap:12px;margin-top:10px}.askrow .go{margin-top:0;width:auto;padding:8px 18px}.askrow .skip{font-size:12px;font-weight:600;color:var(--mute);text-decoration:underline}",
      ".av.ghost{background:transparent;box-shadow:none}.shared{font-size:11.5px;color:var(--mute);margin:2px 0 6px 38px}",
      ".card .hold{font-size:12px;color:var(--mute);background:var(--soft);border-radius:10px;padding:8px 10px}",
      ".composer{display:flex;align-items:flex-end;gap:9px;padding:11px 12px;background:#fff;border-top:1px solid var(--line);flex:none}",
      ".composer textarea{flex:1;resize:none;border:0;background:#F2F4FB;border-radius:20px;padding:11px 15px;font:inherit;font-size:13.5px;color:var(--ink);max-height:96px;line-height:1.35}",
      ".composer textarea::placeholder{color:#8B94A8}",
      ".send{width:40px;height:40px;border-radius:50%;background:var(--accent);color:var(--primary);display:flex;align-items:center;justify-content:center;flex:none;transition:opacity .15s}.send[disabled]{opacity:.45;cursor:default}",
      ".sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}",
    ].join("\n");
  }

  // ---------------------------------------------------------------- the widget
  function init(userConfig) {
    if (document.getElementById("zk-chat-host")) return window.ZunkireeChat;
    var cfg = merge(DEFAULT_CONFIG, userConfig || {});
    var transport = cfg.transport || (cfg.connection && cfg.connection.inbox ? createChatwootTransport(cfg) : createMockTransport());
    // Guidance is for real conversations. The built-in demo answers by itself, so it does not need it.
    var isReal = Boolean(cfg.transport || (cfg.connection && cfg.connection.inbox));

    // ----- notification sound: a soft two-note "ding" made by the browser itself (no file to host, nothing for the security policy).
    var AudioCtor = window.AudioContext || window.webkitAudioContext;
    var soundOn = Boolean(AudioCtor && cfg.sound && cfg.sound.enabled && isReal);
    var audioCtx = null;
    var lastDing = 0;
    var muted = false;
    try {
      muted = window.localStorage.getItem(MUTE_KEY) === "1";
    } catch {
      /* storage can be blocked: sound simply starts on */
    }
    // ----- the expand button: the normal corner window <-> a wide centred window over a blurred page, on every screen. The choice is remembered in this browser.
    var expanded = false;
    try {
      expanded = window.localStorage.getItem(EXPAND_KEY) === "1";
    } catch {
      /* storage can be blocked: the chat simply opens in the normal size */
    }
    /** Builds one expand/shrink button (the same one is drawn in both headers). */
    function expandBtn(cls, size) {
      return el(
        "button",
        {
          type: "button",
          class: cls + " xpand",
          "aria-label": expanded ? "Shrink chat" : "Expand chat",
          "aria-pressed": String(expanded),
          onclick: toggleExpand,
        },
        [svg(expanded ? ICON.collapse : ICON.expand, size)]
      );
    }
    function toggleExpand() {
      expanded = !expanded;
      try {
        window.localStorage.setItem(EXPAND_KEY, expanded ? "1" : "0");
      } catch {
        /* ignore */
      }
      zk.classList.toggle("expanded", expanded);
      Array.prototype.forEach.call(root.querySelectorAll(".xpand"), function (b) {
        b.setAttribute("aria-label", expanded ? "Shrink chat" : "Expand chat");
        b.setAttribute("aria-pressed", String(expanded));
        b.textContent = "";
        b.appendChild(svg(expanded ? ICON.collapse : ICON.expand, b.classList.contains("xbtn") ? 14 : 18));
      });
    }
    /** Browsers only allow sound after a click or key press, so this is called from those moments. It never throws. */
    function unlockAudio() {
      if (!soundOn) return;
      try {
        if (!audioCtx) audioCtx = new AudioCtor();
        if (audioCtx.state === "suspended" && audioCtx.resume) audioCtx.resume();
      } catch {
        audioCtx = null;
      }
    }
    /** Plays the ding unless muted, not yet allowed by the browser, or one just played (a burst of replies is one sound). */
    function ding() {
      if (!soundOn || muted || !audioCtx || audioCtx.state !== "running") return;
      var now = Date.now();
      if (now - lastDing < 1500) return;
      lastDing = now;
      try {
        var t = audioCtx.currentTime;
        [[880, 0], [1318.5, 0.14]].forEach(function (note) {
          var osc = audioCtx.createOscillator();
          var gain = audioCtx.createGain();
          osc.type = "sine";
          osc.frequency.value = note[0];
          gain.gain.setValueAtTime(0.0001, t + note[1]);
          gain.gain.exponentialRampToValueAtTime(0.12, t + note[1] + 0.015);
          gain.gain.exponentialRampToValueAtTime(0.0001, t + note[1] + 0.4);
          osc.connect(gain);
          gain.connect(audioCtx.destination);
          osc.start(t + note[1]);
          osc.stop(t + note[1] + 0.45);
        });
      } catch {
        /* a sound must never break the chat */
      }
    }
    /** The header button: switches the sound off or on, and remembers the choice in this browser. */
    function toggleSound(btn) {
      muted = !muted;
      try {
        window.localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
      } catch {
        /* ignore */
      }
      unlockAudio();
      btn.setAttribute("aria-label", muted ? cfg.sound.unmuteLabel : cfg.sound.muteLabel);
      btn.setAttribute("aria-pressed", String(muted));
      btn.textContent = "";
      btn.appendChild(svg(muted ? ICON.soundOff : ICON.soundOn, 18));
    }

    var state = { open: false, view: "home", messages: [], typing: false, quick: [], visitor: null, unread: false, pending: null };
    // Kept in this browser for 7 days (localStorage, shared by every tab), per inbox, so a new tab continues the same chat.
    var storeKey = STORAGE_KEY + (cfg.connection && cfg.connection.inbox ? ":" + cfg.connection.inbox : "");
    var savedChat = readKept(storeKey, STORAGE_KEY);
    if (savedChat && Array.isArray(savedChat.messages)) {
      state.messages = savedChat.messages.filter(function (m) { return m && m.kind !== "failed"; });
      state.visitor = savedChat.visitor || null;
      state.asked = savedChat.asked === true;
    }
    function save() {
      // A "Try again" notice is never kept: it only makes sense on the page where the send failed.
      writeKept(storeKey, { messages: state.messages.filter(function (m) { return m.kind !== "failed"; }).slice(-80), visitor: state.visitor, asked: state.asked === true });
    }

    var host = el("div", { id: "zk-chat-host" });
    var root = host.attachShadow({ mode: "open" });
    root.appendChild(el("style", { text: styles(cfg) }));
    var zk = el("div", { class: "zk" });
    if (expanded) zk.classList.add("expanded"); // opens in the size the visitor left it
    root.appendChild(zk);
    var badge = el("span", { class: "badge", "aria-hidden": "true" });
    var launcher = el(
      "button",
      { class: "launcher", type: "button", "aria-label": "Open chat", "aria-expanded": "false", onclick: toggle },
      [el("span", { class: "ico-chat" }, [svg(ICON.chat, 26, "none", "currentColor")]), el("span", { class: "ico-x" }, [svg(ICON.close, 22)]), badge]
    );
    var panel = el("section", { class: "panel", role: "dialog", "aria-label": "Chat with " + cfg.brand.name, "aria-modal": "false" });
    var live = el("div", { class: "sr", "aria-live": "polite", role: "status" });
    // the blurred layer behind the wide window; a click on it shrinks the chat back to normal (it does not close it)
    zk.appendChild(el("div", { class: "backdrop", "aria-hidden": "true", onclick: function () { if (expanded) toggleExpand(); } }));
    zk.appendChild(panel);
    zk.appendChild(launcher);
    zk.appendChild(live);

    var msgsEl = null;
    var inputEl = null;
    var sendBtn = null;

    // ----- state changes
    function setView(v) {
      state.view = v;
      render();
    }
    var statusChecked = false;
    function open() {
      unlockAudio();
      if (!statusChecked) {
        statusChecked = true;
        if (transport.checkStatus) transport.checkStatus(); // "away" shows from the start, not after the first message
      }
      state.open = true;
      state.unread = false;
      zk.classList.add("open");
      launcher.setAttribute("aria-expanded", "true");
      launcher.setAttribute("aria-label", "Close chat");
      badge.classList.remove("on");
      render();
      if (state.view === "chat") focusChat();
    }
    function close() {
      state.open = false;
      zk.classList.remove("open");
      launcher.setAttribute("aria-expanded", "false");
      launcher.setAttribute("aria-label", "Open chat");
      launcher.focus({ preventScroll: true });
    }
    function toggle() {
      if (state.open) close();
      else open();
    }

    function pushMessage(m) {
      m.id = uid();
      m.ts = Date.now();
      state.messages.push(m);
      save();
      if (msgsEl) renderMessages();
      if (m.from === "agent") {
        live.textContent = cfg.agent.name + ": " + (m.text || "");
        if (!state.open || state.view !== "chat") {
          state.unread = true;
          badge.classList.add("on");
        }
      }
    }

    var typingTimer = null;
    /** The dots show from the visitor's send until the next message from the team, and never longer than TYPING_MAX_MS. */
    function setTyping(on) {
      if (typingTimer) window.clearTimeout(typingTimer);
      typingTimer = null;
      state.typing = on;
      if (on) {
        typingTimer = window.setTimeout(function () {
          typingTimer = null;
          state.typing = false;
          if (msgsEl) renderMessages();
        }, TYPING_MAX_MS);
      }
      if (msgsEl) renderMessages();
    }

    var hooks = {
      /** The visitor's message really reached the team (the real transport calls this after the server accepted it). */
      sent: function () {
        // Deliberately silent. Some sites still pass guide.afterSend; showing it would double up with EdgeX's holding message.
      },
      /** A plain line from the team's side that does not count as an answer (no quick replies, no details form). */
      notice: function (text) {
        setTyping(false);
        pushMessage({ from: "agent", kind: "text", text: text });
      },
      agentTyping: function (on) {
        setTyping(on);
      },
      /** The server says whether the team is in (office hours). Only a real boolean counts; the header is redrawn when it changes. */
      online: function (isOnline) {
        if (typeof isOnline !== "boolean" || cfg.online === isOnline) return;
        cfg.online = isOnline;
        render();
      },
      /** A send that failed keeps the visitor's words: a notice with a "Try again" button that sends them once more. */
      sendFailed: function (text) {
        setTyping(false);
        pushMessage({ from: "agent", kind: "failed", text: cfg.unavailableText, retry: text });
      },
      /** A saved chat was fetched (reload or a new tab): show both sides in order instead of whatever this browser last stored. */
      history: function (items) {
        // Replies this browser had not seen yet (it already had a chat on screen): flag them like a live reply, without a sound.
        var hadChat = state.messages.length > 0;
        var known = state.messages.filter(function (x) { return x.from === "agent"; }).map(function (x) { return x.text; });
        var fresh = items.filter(function (it) { return it.from === "agent" && known.indexOf(it.text || "") < 0; });
        if (hadChat && fresh.length) {
          live.textContent = cfg.agent.name + ": " + (fresh[fresh.length - 1].text || "");
          if (!state.open || state.view !== "chat") {
            state.unread = true;
            badge.classList.add("on");
          }
        }
        state.messages = items.map(function (it) {
          var m = { id: uid(), ts: it.ts || Date.now(), from: it.from === "visitor" ? "visitor" : "agent", kind: "text", text: it.text || "" };
          if (it.blocks) m.blocks = it.blocks;
          if (it.files) m.files = it.files;
          if (it.ai) m.ai = true;
          if (it.sender) m.sender = it.sender;
          return m;
        });
        state.quick = [];
        save();
        if (msgsEl) renderMessages();
        refreshComposer();
      },
      agentMessage: function (reply) {
        state.typing = false;
        if (typingTimer) window.clearTimeout(typingTimer);
        typingTimer = null;
        state.quick = reply.quick || [];
        var blocks = cleanBlocks(reply.blocks);
        var files = cleanFiles(reply.files);
        // Cards with no words of their own: draw the cards only, no empty bubble.
        pushMessage({ from: "agent", kind: "text", ai: reply.ai === true ? true : undefined, sender: reply.sender || undefined, text: reply.text, blocks: blocks.length ? blocks : undefined, files: files.length ? files : undefined });
        ding();
        // "We'll call you back": the server wants a number, so the WhatsApp question comes right under that message.
        if (reply.ask === "whatsapp") askField("phone");
        // A "share your details" card from the AI starts the questions, and so does the first answer: once per chat.
        else if (blocks.some(function (b) { return b.type === "lead_form"; })) startDetailsFlow();
        else if (cfg.contact.when === "after") window.setTimeout(startDetailsFlow, 700);
      },
    };
    transport.start(state, hooks);

    /** The message box hint: a clearer one until the visitor has asked their first question. */
    function idlePlaceholder() {
      var asked = state.messages.some(function (x) { return x.from === "visitor" && !x.local; });
      return isReal && !asked && cfg.guide.composerHint ? cfg.guide.composerHint : cfg.composerPlaceholder;
    }

    /** Tells a visitor who just shared their details what to do next, with the topics as one-tap starters. */
    function guideAfterDetails() {
      if (!isReal || cfg.contact.when !== "before" || !cfg.guide.afterDetails) return;
      if (state.messages.some(function (x) { return x.guide === "afterDetails"; })) return;
      state.quick = cfg.guide.topics === false ? [] : (cfg.topics || []).slice(0, 6);
      pushMessage({ from: "agent", kind: "text", guide: "afterDetails", text: fill(cfg.guide.afterDetails, state.visitor && state.visitor.name) });
    }

    // ---- details, asked in the chat one at a time (name, then email, then WhatsApp), each skippable, each saved at once.
    var ASK_ORDER = ["name", "email", "phone"];
    var ASK_TEXT = { name: "What's your name?", email: "What's your email?", phone: "What's your WhatsApp number?" };

    function knownField(f) {
      return !!(state.visitor && state.visitor[f]);
    }
    function openAsk() {
      return state.messages.filter(function (x) { return x.kind === "ask" && x.status === "open"; })[0] || null;
    }
    /** Ask one question as an Admizz AI message with an input under it. Skipped when already known or already open. */
    function askField(field) {
      if (knownField(field)) return;
      if (state.messages.some(function (x) { return x.kind === "ask" && x.field === field && x.status === "open"; })) return;
      pushMessage({ from: "agent", kind: "ask", field: field, status: "open", ai: true, text: ASK_TEXT[field] });
    }
    /** The next question not yet answered or skipped in this flow. */
    function askNext() {
      if (openAsk()) return;
      for (var i = 0; i < ASK_ORDER.length; i++) {
        var f = ASK_ORDER[i];
        if (knownField(f)) continue;
        if (state.messages.some(function (x) { return x.kind === "ask" && x.field === f; })) continue; // answered or skipped already
        askField(f);
        return;
      }
    }
    /** The questions start at most once per chat. Skipping all three means no more asking (except the callback request). */
    function startDetailsFlow() {
      if (state.asked || state.bot) return;
      state.asked = true;
      save();
      askNext();
    }
    function answerAsk(m, value) {
      if (m.status !== "open") return;
      m.status = value ? "done" : "skipped";
      m.draft = "";
      if (value) {
        var shown = value;
        if (!state.visitor) state.visitor = { name: "", phone: "", email: "" };
        state.visitor[m.field] = value;
        var part = {};
        part[m.field] = value;
        transport.submitDetails(part); // this one field now, so a visitor who stops after their name still counts
        pushMessage({ from: "visitor", kind: "text", local: true, text: shown });
      } else {
        save();
        renderMessages();
      }
      window.setTimeout(askNext, 450);
    }
    /** The question and its input. Re-drawn with every message, so what is typed is kept in m.draft. */
    function askView(m) {
      var rows = [el("div", { class: "row" }, [el("div", { class: "av", text: "AI" }), el("div", { class: "m a", text: m.text })])];
      if (m.status !== "open") return rows;
      var err = el("div", { class: "err", role: "alert" });
      var phone = m.field === "phone" ? phoneField(cfg.contact.defaultCountryCode, "WhatsApp number", function () { submit(); }) : null;
      var input = phone
        ? phone.input
        : el("input", { type: m.field === "email" ? "email" : "text", autocomplete: m.field === "email" ? "email" : "name", "aria-label": m.field === "email" ? "Your email" : "Your name", placeholder: m.field === "email" ? "you@example.com" : "Your name", maxlength: m.field === "email" ? "200" : "120" });
      if (m.draft) input.value = m.draft;
      input.addEventListener("input", function () { m.draft = input.value; });
      function submit() {
        var v = input.value.trim();
        if (m.field === "name") {
          if (!v) return void (err.textContent = "Please type your name, or skip.");
          return answerAsk(m, v.slice(0, 120));
        }
        if (m.field === "email") {
          if (!EMAIL_PATTERN.test(v)) return void (err.textContent = "Please enter a valid email, or skip.");
          return answerAsk(m, v);
        }
        var e164 = phone.read();
        if (!e164) return void (err.textContent = "Please enter a valid number with its country code, or skip.");
        answerAsk(m, e164);
      }
      if (!phone) input.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); submit(); } });
      var form = el("div", { class: "askbox" }, [
        phone ? phone.node : input,
        el("div", { class: "askrow" }, [
          el("button", { type: "button", class: "go", text: "Send", onclick: submit }),
          el("button", { type: "button", class: "skip", text: "Skip", onclick: function () { answerAsk(m, null); } }),
        ]),
        err,
      ]);
      rows.push(el("div", { class: "row" }, [el("div", { class: "av ghost" }), el("div", { class: "card" }, [form])]));
      return rows;
    }

    /** In "before" mode nothing is sent until the visitor has shared how to reach them. */
    function needsDetails() {
      return cfg.contact.when === "before" && !state.visitor;
    }
    function ensureDetailsCard() {
      if (!state.messages.some(function (x) { return x.kind === "details"; })) pushMessage({ from: "agent", kind: "details" });
    }

    /** While the form is open (ask-before mode) the message box waits, so the form stays the focus. */
    function refreshComposer() {
      if (!inputEl) return;
      var waiting = needsDetails();
      inputEl.disabled = waiting;
      inputEl.placeholder = waiting ? "Share your details to start" : idlePlaceholder();
      if (sendBtn) sendBtn.disabled = waiting || !inputEl.value.trim();
    }
    /** Puts the cursor where the visitor should type next: the form's first field, or the message box. */
    function focusChat() {
      if (needsDetails() && msgsEl) {
        var first = msgsEl.querySelector("input");
        if (first) first.focus();
      } else if (inputEl) {
        inputEl.focus();
      }
    }

    function sendVisitor(text) {
      text = (text || "").trim();
      if (!text) return;
      if (needsDetails()) {
        state.pending = text;
        ensureDetailsCard();
        if (msgsEl) renderMessages();
        return;
      }
      state.quick = [];
      unlockAudio();
      pushMessage({ from: "visitor", kind: "text", text: text });
      refreshComposer(); // the "type your question" hint only belongs before the first question
      if (state.bot) return; // the hidden form field was filled: show it as sent, deliver nothing
      transport.send(text);
      if (isReal) setTyping(true); // the answer is on its way; ends with the next message from the team
    }

    // ----- views
    function render() {
      panel.textContent = "";
      msgsEl = inputEl = sendBtn = null;
      if (state.view === "chat") renderChat();
      else if (state.view === "messages") renderMessagesTab();
      else renderHome();
    }

    function teamLine() {
      return el("div", { class: "team" }, [
        el("div", { class: "stack" }, cfg.team.map(function (t) { return el("span", { style: "background:" + t.color, text: t.initials }); })),
        el("small", null, [
          el("b", null, [el("span", { class: "dot" + (cfg.online ? "" : " off") }), cfg.online ? cfg.onlineTitle : cfg.offlineTitle]),
          cfg.online ? cfg.onlineSub : cfg.offlineSub,
        ]),
      ]);
    }

    function footer(active) {
      return [
        el("nav", { class: "nav", "aria-label": "Chat sections" }, [
          el("button", { type: "button", class: active === "home" ? "on" : "", "aria-current": active === "home" ? "page" : null, onclick: function () { setView("home"); } }, [svg(ICON.home, 20), "Home"]),
          el("button", { type: "button", class: active === "messages" ? "on" : "", "aria-current": active === "messages" ? "page" : null, onclick: function () { setView("messages"); } }, [svg(ICON.msgs, 20), "Messages"]),
        ]),
        el("div", { class: "pw", text: "Powered by " + cfg.poweredBy }),
      ];
    }

    function renderHome() {
      var b = cfg.brand;
      panel.appendChild(
        el("div", { class: "hero" }, [
          el("div", { class: "top" }, [
            b.logo ? el("img", { src: b.logo, alt: b.name }) : el("span", { class: "name", text: b.name }),
            el("div", { class: "tbtns" }, [
              expandBtn("xbtn", 14),
              el("button", { type: "button", class: "xbtn", "aria-label": "Close chat", onclick: close }, [svg(ICON.close, 14)]),
            ]),
          ]),
          el("h2", { text: cfg.greeting }),
          teamLine(),
        ])
      );
      var home = el("div", { class: "home" });
      home.appendChild(
        el("button", { type: "button", class: "start", onclick: function () { setView("chat"); focusChat(); } }, [
          el("div", null, [el("b", { text: cfg.startCard.title }), el("span", { class: "sub", text: cfg.startCard.sub })]),
          el("span", { class: "arrow" }, [svg(ICON.arrow, 16)]),
        ])
      );
      if (cfg.topics.length) {
        home.appendChild(el("div", { class: "sec", text: cfg.topicsTitle }));
        home.appendChild(
          el("div", { class: "chips" }, cfg.topics.map(function (t) {
            return el("button", { type: "button", class: "chip", text: t, onclick: function () { setView("chat"); sendVisitor(t); } });
          }))
        );
      }
      if (cfg.link && cfg.link.url) {
        home.appendChild(
          el("a", { class: "linkrow", href: cfg.link.url, target: "_blank", rel: "noopener" }, [
            el("i", null, [svg(ICON.link, 17)]),
            el("div", null, [el("b", { text: cfg.link.label }), el("small", { text: cfg.link.sub || "" })]),
          ])
        );
      }
      panel.appendChild(home);
      footer("home").forEach(function (n) { panel.appendChild(n); });
    }

    function renderMessagesTab() {
      var list = el("div", { class: "list" }, [el("h3", { text: "Messages" })]);
      var last = state.messages.filter(function (m) { return m.kind === "text"; }).slice(-1)[0];
      if (last) {
        list.appendChild(
          el("button", { type: "button", class: "convo", onclick: function () { setView("chat"); } }, [
            el("div", { class: "av" + (cfg.online ? " on" : ""), text: cfg.agent.initials }),
            el("div", { style: "min-width:0" }, [el("b", { text: cfg.agent.name }), el("small", { text: (last.from === "visitor" ? "You: " : "") + last.text })]),
          ])
        );
      } else {
        list.appendChild(
          el("div", { class: "empty" }, [
            el("b", { text: "No messages yet" }),
            "Start a conversation and your messages will show up here.",
            el("div", null, [el("button", { type: "button", class: "btn", text: "Start a conversation", onclick: function () { setView("chat"); } })]),
          ])
        );
      }
      panel.appendChild(list);
      footer("messages").forEach(function (n) { panel.appendChild(n); });
    }

    function renderChat() {
      panel.appendChild(
        el("div", { class: "bar" }, [
          el("button", { type: "button", class: "iconbtn", "aria-label": "Back", onclick: function () { setView("home"); } }, [svg(ICON.back, 20)]),
          el("div", { class: "av" + (cfg.online ? " on" : ""), text: "AI" }),
          el("div", { class: "grow" }, [
            el("b", { text: cfg.aiName }),
            el("small", { text: cfg.online ? cfg.onlineTitle : cfg.offlineTitle }),
          ]),
          soundOn
            ? el(
                "button",
                {
                  type: "button",
                  class: "iconbtn",
                  "aria-label": muted ? cfg.sound.unmuteLabel : cfg.sound.muteLabel,
                  "aria-pressed": String(muted),
                  onclick: function (e) { toggleSound(e.currentTarget); },
                },
                [svg(muted ? ICON.soundOff : ICON.soundOn, 18)]
              )
            : null,
          expandBtn("iconbtn", 18),
          el("button", { type: "button", class: "iconbtn", "aria-label": "Close chat", onclick: close }, [svg(ICON.close, 18)]),
        ])
      );
      msgsEl = el("div", { class: "msgs", role: "log", "aria-label": "Conversation" });
      panel.appendChild(msgsEl);

      inputEl = el("textarea", { rows: "1", placeholder: idlePlaceholder(), "aria-label": "Message", maxlength: "2000" });
      sendBtn = el("button", { type: "button", class: "send", "aria-label": "Send message", disabled: true }, [svg(ICON.arrow, 18)]);
      function sync() {
        sendBtn.disabled = !inputEl.value.trim();
        inputEl.style.height = "auto";
        inputEl.style.height = Math.min(inputEl.scrollHeight, 96) + "px";
      }
      function submit() {
        var v = inputEl.value;
        if (!v.trim()) return;
        inputEl.value = "";
        sync();
        sendVisitor(v);
        inputEl.focus();
      }
      inputEl.addEventListener("input", sync);
      inputEl.addEventListener("keydown", function (e) {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          submit();
        }
      });
      sendBtn.addEventListener("click", submit);
      panel.appendChild(el("div", { class: "composer" }, [inputEl, sendBtn]));
      panel.appendChild(el("div", { class: "pw", text: "Powered by " + cfg.poweredBy }));

      if (!state.messages.length) {
        // A short welcome so the screen is never empty.
        // One short line, from Admizz AI. Nothing else is said until the visitor writes.
        if (cfg.welcome) {
          state.messages.push({ id: uid(), ts: Date.now(), from: "agent", kind: "text", ai: true, text: cfg.welcome });
          save();
        }
      }
      if (needsDetails()) ensureDetailsCard();
      renderMessages();
      refreshComposer();
    }

    /** Who a message is from: "Admizz AI" for EdgeX's AI (the zk_ai flag), a counselor's first name, else "Admizz counselor". */
    function senderName(m) {
      if (m.ai) return cfg.aiName;
      return m.sender || cfg.counselorName;
    }
    function avatarText(m) {
      return m.ai ? "AI" : (m.sender || cfg.counselorName).charAt(0).toUpperCase();
    }

    function renderMessages() {
      if (!msgsEl) return;
      var nearBottom = msgsEl.scrollHeight - msgsEl.scrollTop - msgsEl.clientHeight < 80;
      msgsEl.textContent = "";
      msgsEl.appendChild(el("div", { class: "day", text: "Today" }));
      state.messages.forEach(function (m, i) {
        if (m.kind === "details") return msgsEl.appendChild(detailsCard(m));
        if (m.kind === "failed") return msgsEl.appendChild(failedView(m));
        if (m.kind === "ask") {
          askView(m).forEach(function (n) { msgsEl.appendChild(n); });
          return;
        }
        var mine = m.from === "visitor";
        var blocks = !mine ? cleanBlocks(m.blocks) : [];
        var files = !mine ? cleanFiles(m.files) : [];
        if (m.text || (!blocks.length && !files.length)) {
          var row = el("div", { class: "row" + (mine ? " v" : "") }, [
            !mine ? el("div", { class: "av", text: avatarText(m) }) : null,
            el("div", { class: "m " + (mine ? "v" : "a"), text: m.text }),
          ]);
          msgsEl.appendChild(row);
        }
        files.forEach(function (f) { msgsEl.appendChild(fileView(f)); });
        blocks.forEach(function (b, bi) {
          // What the visitor did with a slider (the value, and that it was sent) is kept on the message, so a redraw does not undo it.
          var kept = m.sliders && m.sliders[bi];
          if (kept && b.type === "range_slider") {
            if (typeof kept.value === "number") b.value = Math.min(b.max, Math.max(b.min, kept.value));
            if (kept.sent === true) b.sent = true;
          }
          b.keep = function (patch) {
            m.sliders = m.sliders || {};
            var cur = m.sliders[bi] || {};
            if (patch.value !== undefined) cur.value = patch.value;
            if (patch.sent) cur.sent = true;
            m.sliders[bi] = cur;
            if (patch.sent) save();
          };
          var view = blockView(b);
          if (view) msgsEl.appendChild(view);
        });
        var next = state.messages[i + 1];
        if (!next || next.from !== m.from || next.kind === "details" || next.kind === "ask" || (!mine && senderName(next) !== senderName(m))) {
          msgsEl.appendChild(el("div", { class: "meta" + (mine ? " v" : ""), text: (mine ? "" : senderName(m) + " · ") + clock(m.ts) }));
        }
      });
      if (state.typing) msgsEl.appendChild(el("div", { class: "typing", "aria-label": cfg.agent.name + " is typing" }, [el("i"), el("i"), el("i")]));
      if (state.quick.length && !state.typing) {
        msgsEl.appendChild(el("div", { class: "qr" }, state.quick.map(function (q) { return el("button", { type: "button", text: q, onclick: function () { sendVisitor(q); } }); })));
      }
      if (nearBottom || state.typing) msgsEl.scrollTop = msgsEl.scrollHeight;
    }

    /** A message that could not be sent: what the visitor typed is kept, and one tap sends it again. */
    function failedView(m) {
      var row = el("div", { class: "row" }, [
        el("div", { class: "av", text: cfg.agent.initials.charAt(0) }),
        el("div", { class: "m a" }, [
          document.createTextNode(m.text),
          m.retry
            ? el("button", {
                type: "button",
                class: "retry",
                text: "Try again",
                onclick: function () {
                  var again = m.retry;
                  state.messages = state.messages.filter(function (x) { return x !== m; });
                  save();
                  renderMessages();
                  unlockAudio();
                  transport.send(again);
                  if (isReal) setTyping(true);
                },
              })
            : null,
        ]),
      ]);
      return row;
    }

    /** A counselor's picture (a thumbnail that opens in a new tab) or file (a download link). https only, text nodes only. */
    function fileView(f) {
      if (f.kind === "image") {
        return el("a", { class: "zk-img", href: f.url, target: "_blank", rel: "noopener noreferrer", "aria-label": "Open " + f.name }, [
          el("img", { src: f.thumb || f.url, alt: f.name, loading: "lazy", referrerpolicy: "no-referrer" }),
        ]);
      }
      return el("a", { class: "zk-link zk-file", href: f.url, target: "_blank", rel: "noopener noreferrer", text: "\u2B07 " + f.name });
    }

    /** A card or button row from the AI. Text nodes only; links open in a new tab; a tap sends its label as the visitor's message. */
    function blockView(b) {
      if (b.type === "lead_form") return null; // only a signal (see agentMessage): no card of its own
      function link(label, url) {
        return el("a", { class: "zk-link", href: url, target: "_blank", rel: "noopener noreferrer", text: label });
      }
      function buttons(list) {
        return el("div", { class: "zk-acts" }, list.map(function (a) { return el("button", { type: "button", text: a.label, onclick: function () { sendVisitor(a.label); } }); }));
      }
      if (b.type === "quick_chips") return el("div", { class: "qr" }, b.chips.map(function (c) { return el("button", { type: "button", text: c.label, onclick: function () { sendVisitor(c.label); } }); }));
      if (b.type === "course_results") {
        return el("div", { class: "zkc" }, [
          b.title ? el("b", { class: "zkc-t", text: b.title }) : null,
          b.subtitle ? el("small", { class: "zkc-s", text: b.subtitle }) : null,
          el("ul", { class: "zkc-l" }, b.items.map(function (it) {
            var facts = [it.university, it.city, it.duration, it.fee, it.intakes, it.ielts ? (/^ielts\b/i.test(it.ielts) ? it.ielts : "IELTS " + it.ielts) : ""].filter(Boolean).join(" · ");
            return el("li", {}, [el("b", { text: it.name }), facts ? el("span", { text: facts }) : null, it.url ? link("View", it.url) : null]);
          })),
          b.actions.length ? buttons(b.actions) : null,
        ]);
      }
      if (b.type !== "university_card") return moreView(b, buttons);
      return el("div", { class: "zkc" }, [
        el("b", { class: "zkc-t", text: b.title || b.name }),
        b.subtitle || b.city ? el("small", { class: "zkc-s", text: b.subtitle || b.city }) : null,
        el("dl", { class: "zkc-d" }, b.rows.reduce(function (acc, r) { acc.push(el("dt", { text: r.label }), el("dd", { text: r.value })); return acc; }, [])),
        b.url ? link("View", b.url) : null,
        b.actions.length ? buttons(b.actions) : null,
      ]);
    }

    /** The display-only card types. Text nodes only; nothing here sends anything except the action buttons (a tap sends the label). */
    function moreView(b, buttons) {
      function head() { return [b.title ? el("b", { class: "zkc-t", text: b.title }) : null, b.subtitle ? el("small", { class: "zkc-s", text: b.subtitle }) : null]; }
      function tail() { return b.actions.length ? buttons(b.actions) : null; }
      function card(kids) { return el("div", { class: "zkc" }, head().concat(kids, [tail()])); }
      var mark = { pass: "\u2713", partial: "~", fail: "\u2717", info: "\u2022" };
      if (b.type === "info_card") {
        return card([el("b", { class: "zkc-t", text: b.heading }), el("dl", { class: "zkc-d" }, b.rows.reduce(function (acc, r) { acc.push(el("dt", { text: r.label }), el("dd", { text: r.value })); return acc; }, []))]);
      }
      if (b.type === "comparison_table") {
        var table = el("table", { class: "zkc-tb" }, [
          el("thead", {}, [el("tr", {}, [el("th", { scope: "col", text: "" })].concat(b.columns.map(function (c) { return el("th", { scope: "col", text: c }); })))]),
          el("tbody", {}, b.rows.map(function (r) { return el("tr", {}, [el("th", { scope: "row", text: r.label })].concat(r.values.map(function (v) { return el("td", { text: v || "\u2014" }); }))); })),
        ]);
        return card([el("div", { class: "zkc-sc", tabindex: "0", role: "region", "aria-label": b.title || "Comparison" }, [table])]);
      }
      if (b.type === "checklist") {
        return card([el("ul", { class: "zkc-l zkc-ck" }, b.items.map(function (it) { return el("li", {}, [el("b", { text: "\u2610 " + it.label }), it.note ? el("span", { text: it.note }) : null]); }))]);
      }
      if (b.type === "timeline") {
        return card([el("ul", { class: "zkc-l" }, b.events.map(function (e) { return el("li", {}, [el("small", { class: "zkc-s", text: e.when }), el("b", { text: e.title }), e.detail ? el("span", { text: e.detail }) : null]); }))]);
      }
      if (b.type === "stepper") {
        return card([el("ol", { class: "zkc-l zkc-ol" }, b.steps.map(function (st) { return el("li", {}, [el("b", { text: st.title }), st.detail ? el("span", { text: st.detail }) : null]); }))]);
      }
      if (b.type === "accordion") {
        return card(b.items.map(function (it) {
          return el("details", { class: "zkc-ac" }, [el("summary", { text: it.title }), it.summary ? el("small", { class: "zkc-s", text: it.summary }) : null, el("p", { text: it.detail })]);
        }));
      }
      if (b.type === "match_cards") {
        return card(b.items.map(function (it) {
          return el("div", { class: "zkc-m" }, [
            el("b", { text: it.label }), el("small", { class: "zkc-s", text: it.tierLabel }),
            it.reasons.length ? el("ul", { class: "zkc-l" }, it.reasons.map(function (r) { return el("li", {}, [el("span", { text: mark[r.status] + " " + r.text })]); })) : null,
          ]);
        }));
      }
      if (b.type === "eligibility_meter") {
        return card([el("b", { class: "zkc-t", text: b.verdict }), el("ul", { class: "zkc-l" }, b.checks.map(function (c) {
          return el("li", {}, [el("b", { text: (c.ok ? "\u2713 " : "\u2717 ") + c.label }), c.detail ? el("span", { text: c.detail }) : null]);
        }))]);
      }
      // Tiles and options: a tap sends the label as the visitor's message, exactly like a chip (single choice, even for a multi-select card).
      if (b.type === "journey_cards") {
        return card([el("div", { class: "zk-tiles" }, b.tiles.map(function (t) {
          return el("button", { type: "button", class: "zk-tile", onclick: function () { sendVisitor(t.title); } }, [el("b", { text: t.title }), el("span", { text: t.description })]);
        }))]);
      }
      if (b.type === "choice_cards") {
        return card([el("div", { class: "zk-tiles", role: "group", "aria-label": b.title || "Choose one" }, b.options.map(function (o) {
          return el("button", { type: "button", class: "zk-tile", onclick: function () { sendVisitor(o.label); } }, [el("b", { text: o.label }), o.hint ? el("span", { text: o.hint }) : null]);
        }))]);
      }
      if (b.type === "profile_summary") {
        return card([
          b.welcomeBack ? el("small", { class: "zkc-s", text: "Welcome back" }) : null,
          el("dl", { class: "zkc-d" }, b.rows.reduce(function (acc, r) { acc.push(el("dt", { text: r.label }), el("dd", { text: r.value })); return acc; }, [])),
          b.missing.length ? el("small", { class: "zkc-s", text: "Still to share: " + b.missing.join(", ") }) : null,
        ]);
      }
      // A slider with the chosen value and a Send button: Send posts the value as the visitor's message (like a tap). Arrow keys,
      // Home/End and PageUp/PageDown work on the native range input; the value is also read out by screen readers.
      if (b.type === "range_slider") {
        var fmt = function (n) { return n.toLocaleString("en-US", { maximumFractionDigits: 2 }); };
        var word = /^[A-Za-z]{3}$/.test(b.unit); // "USD" goes after the number, a symbol such as "$" before it
        var shownText = function (n) { return word ? fmt(n) + " " + b.unit : b.unit + fmt(n); };
        // The chosen value and "sent" live on the block, so a redraw (a new message arriving) keeps what the visitor set.
        var out = el("output", { class: "zk-val", "aria-live": "polite", text: shownText(b.value) });
        var range = el("input", { type: "range", class: "zk-range", min: String(b.min), max: String(b.max), step: String(b.step), value: String(b.value), "aria-label": b.title || "Choose a value", "aria-valuetext": shownText(b.value), disabled: b.sent === true });
        range.addEventListener("input", function () {
          var n = Number(range.value);
          b.value = n;
          if (b.keep) b.keep({ value: n });
          out.textContent = shownText(n);
          range.setAttribute("aria-valuetext", shownText(n));
        });
        var go = el("button", { type: "button", class: "zk-send", text: b.sent ? "Sent" : "Send", disabled: b.sent === true });
        go.addEventListener("click", function () {
          var n = Number(range.value);
          if (!isFinite(n)) return;
          b.sent = true;
          if (b.keep) b.keep({ value: n, sent: true });
          go.disabled = true;
          range.disabled = true;
          go.textContent = "Sent";
          sendVisitor(word ? String(n) + " " + b.unit : b.unit + String(n)); // "15000 USD" / "$15000": the search service reads it as the answer
        });
        return card([el("div", { class: "zk-slider" }, [out, range, go])]);
      }
      // cost_calculator: read only, a table of the parts and a total
      var total = b.parts.reduce(function (n, p) { return n + p.value; }, 0);
      var money = function (n) { return b.currency + " " + n.toLocaleString("en-US", { maximumFractionDigits: 2 }); };
      return card([
        el("table", { class: "zkc-tb" }, [el("tbody", {}, b.parts.map(function (p) { return el("tr", {}, [el("th", { scope: "row", text: p.label }), el("td", { text: money(p.value) })]); }).concat([el("tr", { class: "zkc-tot" }, [el("th", { scope: "row", text: "Total" }), el("td", { text: money(total) })])]))]),
        b.note ? el("small", { class: "zkc-s", text: b.note }) : null,
        el("small", { class: "zkc-s", text: "Estimates only. A counselor can confirm." }),
      ]);
    }

    function detailsCard() {
      var c = cfg.contact;
      if (state.visitor) {
        return el("div", { class: "shared", text: "\u2713 Details shared" });
      }
      var nameIn = c.name.show ? el("input", { type: "text", autocomplete: "name", "aria-label": "Your name", placeholder: "Your full name", maxlength: "120" }) : null;
      var phoneCtl = c.phone.show ? phoneField(c.defaultCountryCode, "WhatsApp number") : null;
      var phoneIn = phoneCtl ? phoneCtl.input : null;
      var emailIn = c.email.show ? el("input", { type: "email", autocomplete: "email", "aria-label": "Email", placeholder: "you@example.com", maxlength: "200" }) : null;
      var err = el("div", { class: "err", role: "alert" });
      // Spam trap: invisible to people, so only a script that fills every field will fill it.
      var trap = el("input", { type: "text", name: "website", tabindex: "-1", autocomplete: "off", "aria-hidden": "true", style: "position:absolute;left:-9999px;width:1px;height:1px;opacity:0" });
      function field(label, input, required) {
        return input ? [el("label", { text: label + (required ? "" : " (optional)") }), input] : [];
      }
      var intro = c.when === "before" ? c.introBefore : c.introAfter;
      var kids = [el("p", { text: intro })];
      if (state.pending) kids.push(el("p", { class: "hold", text: c.holdNote }));
      kids = kids
        .concat(field("Your name", nameIn, c.name.required))
        .concat(phoneCtl ? [el("label", { text: "WhatsApp number" + (c.phone.required ? "" : " (optional)") }), phoneCtl.node] : [])
        .concat(field("Email", emailIn, c.email.required))
        .concat([trap, err, el("button", { type: "submit", class: "go", text: c.submit })]);

      var form = el("form", {
        novalidate: true,
        onsubmit: function (e) {
          e.preventDefault();
          var n = nameIn ? nameIn.value.trim() : "";
          var typedPhone = phoneIn ? phoneIn.value.trim() : "";
          var p = phoneCtl ? phoneCtl.read() : "";
          var em = emailIn ? emailIn.value.trim() : "";
          var digits = p.replace(/\D/g, "");
          var problems = [];
          if (nameIn && c.name.required && !n) problems.push("your name");
          if (phoneIn && (c.phone.required || typedPhone) && !p) problems.push("a valid WhatsApp number");
          if (emailIn && ((c.email.required && !em) || (em && !EMAIL_PATTERN.test(em)))) problems.push(em ? "a valid email" : "your email");
          if (problems.length) {
            err.textContent = "Please add " + problems.join(" and ") + ".";
            return;
          }
          if ((phoneIn || emailIn) && digits.length < 7 && !em) {
            var how = phoneIn && emailIn ? "a WhatsApp number or an email" : phoneIn ? "a WhatsApp number" : "an email";
            err.textContent = "Please add " + how + " so we can reach you.";
            return;
          }
          unlockAudio();
          if (trap.value) state.bot = true;
          state.visitor = { name: n, phone: p, email: em };
          var held = state.pending;
          state.pending = null;
          save();
          renderMessages();
          refreshComposer();
          if (held) sendVisitor(held);
          else if (!state.bot) {
            transport.submitDetails(state.visitor);
            guideAfterDetails();
          }
          if (inputEl) inputEl.focus();
        },
      }, kids);
      return el("div", { class: "row" }, [el("div", { class: "av", text: cfg.agent.initials.charAt(0) }), el("div", { class: "card" }, [form])]);
    }

    zk.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && state.open) close();
    });

    document.body.appendChild(host);
    render();
    return window.ZunkireeChat;
  }

  /** Hides or shows the whole widget (for example on pages where chat must not appear). Safe before init. */
  function setHidden(hidden) {
    var host = document.getElementById("zk-chat-host");
    if (host) host.style.display = hidden ? "none" : "";
  }

  window.ZunkireeChat = { init: init, setHidden: setHidden, version: "0.3.1" };
})();
