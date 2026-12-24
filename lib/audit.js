/**
 * The audit. Pure: give it plain cookie objects and a little context, get back
 * findings, each naming its own evidence.
 *
 * The rule this file exists to obey: a browser does not record everything people
 * assume it does, so nothing here may claim more than it can show.
 *
 *   KNOWABLE   name, domain, path, expiry, size, Secure, HttpOnly, SameSite,
 *              host-only, and whether the value looks encrypted or opaque
 *   NOT        when the cookie was created (no such field exists), who set it in
 *              a page, or what a site does with it afterwards
 *
 * So "old" is defined by expiry, "unused" needs the browsing history and is
 * opt-in, and "known tracker" means the name or hostname matches something
 * publicly documented. Every finding carries a `why` string for exactly this
 * reason, and the dashboard shows it.
 */
import { FAMILIES, TRACKER_DOMAINS } from "./trackers.js";
import { api } from "../lib/browser-api.js";

export const SIZE_FAT = 4096;        // Chrome's per-cookie ceiling; at it, or over: broken by design
export const SIZE_BIG = 1024;        // a cookie this size is usually a blob, not a setting
export const FAR_FUTURE_DAYS = 730;  // two years out: it will outlive the browser it was set in

function familyOf(name) {
  for (const [key, family] of Object.entries(FAMILIES)) {
    for (const pattern of family.names) if (pattern.test(name)) return { key, ...family };
  }
  return null;
}

export function domainMatchesTracker(domain) {
  const d = String(domain || "").replace(/^\./, "").toLowerCase();
  return TRACKER_DOMAINS.find((t) => d === t || d.endsWith("." + t)) || null;
}

/**
 * The site a host belongs to. This is the same question `siteOf` answers, and it
 * must give the same answer: "Sites" and the "unused" analysis both ask "which
 * site is this", and a naive last-two-labels rule answers "co.uk" for every
 * .co.uk site — collapsing them into one in the count and hiding every unused
 * cookie behind a public suffix (any .co.uk visit marks them all as seen).
 * Delegating keeps one source of truth for "the site".
 */
export function registrable(host) {
  return siteOf(host);
}

/**
 * Suffixes where the last two labels are NOT the site: for these, "bbc.co.uk"
 * must resolve to "bbc.co.uk", never to "co.uk". Getting this wrong is not a
 * cosmetic bug — "delete everything for this website" would delete for a whole
 * country. The list is short and checkable on purpose; anything not on it falls
 * back to the two-label rule, which is right for .com, .org, .net and the rest.
 */
export const MULTI_LABEL_SUFFIXES = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "net.uk", "sch.uk", "ltd.uk", "plc.uk",
  "com.au", "net.au", "org.au", "edu.au", "gov.au", "id.au",
  "co.nz", "net.nz", "org.nz", "ac.nz", "govt.nz",
  "co.jp", "ne.jp", "or.jp", "ac.jp", "go.jp", "com.br", "com.mx", "com.ar", "com.co", "com.pe",
  "com.tr", "com.cn", "com.tw", "com.hk", "com.sg", "com.my", "com.ph", "com.vn", "com.pk", "com.ng",
  "co.in", "net.in", "org.in", "co.za", "co.kr", "co.il", "co.id", "co.th", "com.pl", "com.ua",
  "co.at", "or.at", "com.es", "com.pt", "com.hr", "com.ro", "com.gr", "com.sa", "com.eg",
]);

/** The site a host belongs to, for "delete everything for this website". */
export function siteOf(host) {
  const h = String(host || "").replace(/^\./, "").toLowerCase();
  const parts = h.split(".").filter(Boolean);
  if (parts.length <= 2) return h;
  const take = MULTI_LABEL_SUFFIXES.has(parts.slice(-2).join(".")) ? 3 : 2;
  return parts.slice(-take).join(".");
}

/**
 * Every cookie belonging to one site: the site's own cookies and those of any
 * subdomain. Matched on the domain it is stored for, never on a guess about
 * where it was set, so what gets deleted is exactly what is shown.
 */
export function cookiesForSite(rows, host) {
  const site = siteOf(host);
  if (!site) return { site, rows: [] };
  const mine = rows.filter((r) => {
    const d = String(r.cookie.domain || "").replace(/^\./, "").toLowerCase();
    return d === site || d.endsWith("." + site);
  });
  return { site, rows: mine };
}

/** The distinct hosts a set of rows lives on, for naming them on the button. */
export function hostsOf(rows) {
  return [...new Set(rows.map((r) => String(r.cookie.domain || "").replace(/^\./, "").toLowerCase()))].sort();
}

const days = (ms) => ms / 86400000;

/**
 * @param {object} cookie     a api.cookies.Cookie-shaped record
 * @param {object} ctx
 * @param {number} ctx.now    milliseconds since epoch
 * @param {Set}    ctx.visitedHosts  hosts seen in history (optional; enables "unused")
 */
export function examine(cookie, ctx = {}) {
  const now = ctx.now || Date.now();
  const name = String(cookie.name || "");
  const domain = String(cookie.domain || "");
  const findings = [];
  const add = (kind, severity, title, why, extra = {}) => {
    findings.push({ kind, severity, title, why, ...extra });
    return findings[findings.length - 1];
  };

  /* ---- what it is: a documented family, named ------------------------------ */
  const family = familyOf(name);
  if (family) {
    const f = add("family", family.key === "advertising" ? "high" : family.key === "analytics" ? "medium" : "info",
      `${family.label} cookie`,
      `The name matches the ${family.label.toLowerCase()} family, which ${family.note}. The full list of names is in lib/trackers.js.`, { family: family.key });
  }
  const trackerDomain = domainMatchesTracker(domain);
  if (trackerDomain) {
    add("tracker-domain", "high", "Set by a tracking domain",
      `The cookie lives on ${trackerDomain}, a domain whose business is measurement or advertising. This is not your site's own cookie.`);
  }

  /* ---- how it is set: the flags are the actual security surface ------------ */
  if (cookie.secure === false) {
    add("insecure", "high", "Sent over unencrypted connections",
      "Secure is off, so this cookie can travel over plain http and be read by anyone on the network path.");
  }
  if (cookie.httpOnly === false) {
    add("script-readable", "medium", "Readable by scripts on the page",
      "HttpOnly is off, so any script running on that site can read this value — including one injected through an XSS hole.");
  }
  if (cookie.sameSite === "no_restriction" && cookie.secure === false) {
    add("samesite", "high", "Cross-site and unencrypted",
      "SameSite=None with Secure off: the combination browsers now reject, sent to any site that asks.");
  }
  if (cookie.sameSite === "unspecified") {
    add("samesite-unspecified", "info", "SameSite not set",
      "The browser applies its default (Lax). Not a problem, but the site did not choose it.");
  }
  if (cookie.hostOnly === false && !trackerDomain && !family) {
    add("domain-wide", "info", "Shared across subdomains",
      "This cookie is set for the whole domain rather than one host, so every subdomain can read it.");
  }

  /* ---- how big and how long ----------------------------------------------- */
  const size = (name.length + String(cookie.value || "").length);
  if (size >= SIZE_FAT) {
    add("oversized", "high", "At the size limit",
      `${size} bytes. Browsers cap cookies at ${SIZE_FAT}, so anything near it is usually a large blob that should be storage, not a cookie.`);
  } else if (size >= SIZE_BIG) {
    add("big", "medium", "Unusually large",
      `${size} bytes for a cookie — the usual setting is a few dozen. Large cookies ride along on every request to that domain.`);
  }

  let expiresIn = null, persistent = false;
  if (typeof cookie.expirationDate === "number") {
    persistent = true;
    expiresIn = days(cookie.expirationDate * 1000 - now);
    if (expiresIn > FAR_FUTURE_DAYS) {
      add("far-future", "medium", "Expires years from now",
        `Still valid in ${Math.round(expiresIn / 365 * 10) / 10} years. A long life is how a tracker survives you clearing things by hand.`);
    } else if (expiresIn < 0) {
      add("expired", "info", "Already expired",
        "This one is past its date and only waiting to be swept up. Deleting it changes nothing.");
    }
  } else {
    add("session", "info", "Session cookie",
      "No expiry: it disappears when the browser closes.");
  }

  /* ---- old and unused: only claimed when history can back it ---------------- */
  if (ctx.visitedHosts && ctx.visitedHosts.size && persistent) {
    const site = registrable(domain);
    const seen = ctx.visitedHosts.has(site) || [...ctx.visitedHosts].some((h) => h.endsWith("." + site));
    if (!seen) {
      add("unused", "medium", "Unused — you have not been back",
        `${site} does not appear in your browsing history, but this cookie is still waiting for you there.`);
    }
  }

  return { findings, family: family ? family.key : null, trackerDomain, size, persistent, expiresIn };
}

/**
 * The bucket a cookie is filed under, decided by its most serious finding.
 *
 * Note the family check: only analytics and advertising count as trackers. A
 * consent record or a session cookie is reported (it is in the audit) but filed
 * as ordinary, because a tool that calls everything a tracker is not an audit —
 * it is noise, and people stop reading it.
 */
export function bucket(findings) {
  const order = ["insecure", "oversized", "samesite", "tracker-domain", "family", "far-future", "unused", "big", "script-readable", "expired", "domain-wide", "samesite-unspecified", "session"];
  const kinds = new Set(findings.map((f) => f.kind));
  for (const k of order) {
    if (!kinds.has(k)) continue;
    if (k === "family") {
      const fam = findings.find((f) => f.kind === "family");
      if (!fam || (fam.family !== "analytics" && fam.family !== "advertising")) continue;
    }
    return k;
  }
  return "plain";
}

export const BUCKETS = {
  insecure: { label: "Insecure", tone: "bad", blurb: "Travels unencrypted — readable on the network." },
  oversized: { label: "Oversized", tone: "bad", blurb: "At the browser's size limit." },
  samesite: { label: "Cross-site + unencrypted", tone: "bad", blurb: "SameSite=None with Secure off." },
  "tracker-domain": { label: "Tracking domain", tone: "bad", blurb: "Set by an ad or analytics company's own domain." },
  family: { label: "Known tracker", tone: "warn", blurb: "Name matches a documented analytics or advertising cookie." },
  "far-future": { label: "Years from now", tone: "warn", blurb: "Expiry far enough out to outlive a cleanup." },
  unused: { label: "Unused", tone: "warn", blurb: "The domain is not in your history, but the cookie is still here." },
  big: { label: "Large", tone: "warn", blurb: "Unusually big — sent with every request to that domain." },
  "script-readable": { label: "Script-readable", tone: "warn", blurb: "HttpOnly off: any script on the page can read it." },
  expired: { label: "Expired", tone: "muted", blurb: "Past its date already." },
  "domain-wide": { label: "Domain-wide", tone: "muted", blurb: "Shared across every subdomain." },
  "samesite-unspecified": { label: "SameSite unset", tone: "muted", blurb: "The browser's default applies." },
  session: { label: "Session", tone: "muted", blurb: "Gone when the browser closes." },
  plain: { label: "Everyday", tone: "muted", blurb: "Nothing notable — the bulk of any cookie jar." },
};

/** Grouping for the "one tracker across everything" view. */
export function byName(cookies, ctx = {}) {
  const groups = new Map();
  for (const c of cookies) {
    const key = c.name;
    if (!groups.has(key)) groups.set(key, { name: key, domains: new Set(), count: 0, sites: 0 });
    const g = groups.get(key);
    g.domains.add(String(c.domain || "").replace(/^\./, ""));
    g.count += 1;
  }
  return [...groups.values()]
    .map((g) => ({ ...g, domains: [...g.domains].sort() }))
    .filter((g) => g.domains.length > 1)
    .sort((a, b) => b.domains.length - a.domains.length);
}

/** The numbers across the top of the dashboard. */
export function summarise(rows) {
  const total = rows.length;
  const counted = (pred) => rows.filter(pred).length;
  return {
    total,
    trackers: counted((r) => r.bucket === "family" || r.bucket === "tracker-domain"),
    insecure: counted((r) => r.findings.some((f) => f.kind === "insecure" || f.kind === "samesite")),
    unused: counted((r) => r.bucket === "unused"),
    session: counted((r) => !r.persistent),
    bytes: rows.reduce((sum, r) => sum + r.size, 0),
    domains: new Set(rows.map((r) => registrable(r.cookie.domain))).size,
  };
}
