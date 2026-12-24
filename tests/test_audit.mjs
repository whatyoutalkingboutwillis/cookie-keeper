/**
 * Unit tests for Cookie Keeper's audit engine.
 *   node test_audit.mjs
 *
 * The rule being tested as much as the code: never claim more than a browser
 * actually records, and never cry wolf. A flagged cookie must be flagged for a
 * reason the user can check.
 */
import { examine, bucket, byName, summarise, registrable, domainMatchesTracker, BUCKETS, siteOf, cookiesForSite, hostsOf } from "../lib/audit.js";

let passed = 0, failed = 0;
const check = (name, ok, detail) => {
  if (ok) { passed += 1; console.log("  ok   " + name); }
  else { failed += 1; console.log("  FAIL " + name + (detail === undefined ? "" : "  got: " + JSON.stringify(detail))); }
};
const NOW = Date.UTC(2026, 10, 8);
const cookie = (o) => ({ name: "x", value: "", domain: "example.com", path: "/", secure: true, httpOnly: true,
  sameSite: "lax", hostOnly: true, session: true, ...o });
const run = (o, ctx = {}) => { const r = examine(cookie(o), { now: NOW, ...ctx }); return { ...r, bucket: bucket(r.findings) }; };
const kinds = (r) => r.findings.map((f) => f.kind);

console.log("it knows documented families, and says which list said so");
check("_ga is analytics", run({ name: "_ga" }).family === "analytics");
check("IDE is advertising", run({ name: "IDE" }).family === "advertising");
check("PHPSESSID is a session cookie", run({ name: "PHPSESSID" }).family === "session");
check("every family finding names the source list",
  run({ name: "_ga" }).findings.find((f) => f.kind === "family").why.includes("lib/trackers.js"));

console.log("and does NOT call a consent or session cookie a tracker");
// a real consent record is persistent, not a session cookie
const consent = { name: "OptanonConsent", session: false, expirationDate: NOW / 1000 + 86400 * 180 };
check("a consent record is reported but filed as ordinary",
  run(consent).bucket === "plain" && kinds(run(consent)).includes("family"));
check("a session cookie is filed under Session, not under a tracker",
  run({ name: "PHPSESSID" }).bucket === "session");
check("and Session is a plain chip, not an accusation", BUCKETS.session.tone === "muted");
check("a tracker name IS filed as a tracker", run({ name: "_fbp" }).bucket === "family");

console.log("the flags are the security surface, and they are read straight off the cookie");
check("Secure off is the top finding", run({ secure: false }).bucket === "insecure");
check("and it explains the consequence, not just the flag",
  /plain http|network path/.test(run({ secure: false }).findings.find((f) => f.kind === "insecure").why));
check("HttpOnly off is script-readable", kinds(run({ httpOnly: false })).includes("script-readable"));
check("SameSite=None with Secure off is called out", kinds(run({ sameSite: "no_restriction", secure: false })).includes("samesite"));
check("SameSite unset is informational only", run({ sameSite: "unspecified" }).findings.find((f) => f.kind === "samesite-unspecified").severity === "info");

console.log("size, and a long life");
check("a 4 KB value is at the limit", run({ value: "v".repeat(4096) }).bucket === "oversized");
check("1.5 KB is large but not broken", run({ value: "v".repeat(1536) }).bucket === "big");
check("a normal tiny cookie is neither", !kinds(run({ name: "pref", value: "dark" })).includes("big"));
const far = run({ name: "pref", session: false, expirationDate: NOW / 1000 + 86400 * 3650 });
check("ten years out is flagged with the number of years",
  far.bucket === "far-future" && /10 years|9\.9|10\.0/.test(far.findings.find((f) => f.kind === "far-future").why));
check("an already-expired cookie is only informational",
  run({ session: false, expirationDate: NOW / 1000 - 86400 }).findings.find((f) => f.kind === "expired").severity === "info");
check("a session cookie says it dies with the browser",
  /browser closes/i.test(run({}).findings.find((f) => f.kind === "session").why));

console.log("a tracking domain is named, not implied");
check("doubleclick.net is recognised", domainMatchesTracker(".doubleclick.net") === "doubleclick.net");
check("a subdomain of one too", domainMatchesTracker("stats.google-analytics.com") === "google-analytics.com");
check("an ordinary domain is not", domainMatchesTracker("example.com") === null);
check("and the finding names the domain",
  /doubleclick/.test(run({ name: "id", domain: ".doubleclick.net" }).findings.find((f) => f.kind === "tracker-domain").why));

console.log("\u201cunused\u201d is only claimed when history can back it");
const persist = { name: "pref", session: false, expirationDate: NOW / 1000 + 86400 * 400 };
check("nothing is called unused without history", !kinds(run(persist)).includes("unused"));
check("with history and no visit, it is unused", run(persist, { visitedHosts: new Set(["other.com"]) }).bucket === "unused");
check("with a visit to the same site it is not", !kinds(run(persist, { visitedHosts: new Set(["example.com"]) })).includes("unused"));
check("a subdomain visit counts as visiting the site",
  !kinds(run(persist, { visitedHosts: new Set(["shop.example.com"]) })).includes("unused"));
check("the explanation says where the answer came from",
  /history/.test(run(persist, { visitedHosts: new Set(["other.com"]) }).findings.find((f) => f.kind === "unused").why));

console.log("an ordinary cookie stays ordinary");
const plain = run({ name: "currency", value: "USD" });
check("nothing notable produces no findings at all", plain.findings.length === 1, plain.findings);
const ACCUSATORY = ["family", "tracker-domain", "insecure", "samesite", "oversized", "big"];
check("and it is filed as Session — muted, never as a problem",
  plain.bucket === "session" && !ACCUSATORY.includes(plain.bucket), plain.bucket);
check("every bucket has a label and a blurb a person can read",
  Object.values(BUCKETS).every((b) => b.label && b.blurb && b.tone));

console.log("\u201cdelete everything for this website\u201d must never overreach");
check("a plain domain is itself", siteOf("tirerack.com") === "tirerack.com" && siteOf("www.tirerack.com") === "tirerack.com");
check("a country suffix is not mistaken for a site", siteOf("www.bbc.co.uk") === "bbc.co.uk", siteOf("www.bbc.co.uk"));
check("and a deep one resolves to the site, never to the suffix",
  siteOf("sub.deep.example.co.uk") === "example.co.uk" && siteOf("x.com.au") === "x.com.au");
check("a single-label host is left alone", siteOf("localhost") === "localhost");
const jar = [
  { key: "a", cookie: { domain: "www.tirerack.com", name: "bm_lso" } },
  { key: "b", cookie: { domain: ".tirerack.com", name: "ak_bmsc" } },
  { key: "c", cookie: { domain: "tirerack.com", name: "RT" } },
  { key: "d", cookie: { domain: ".ups.com", name: "bm_lso" } },
  { key: "e", cookie: { domain: ".bbc.co.uk", name: "ckns_explicit" } },
  { key: "f", cookie: { domain: "other.co.uk", name: "x" } },
];
const scope = cookiesForSite(jar, "www.tirerack.com");
check("a site\u2019s cookies include its subdomains and its bare domain",
  scope.site === "tirerack.com" && scope.rows.length === 3, scope.rows.map((r) => r.cookie.domain));
check("another site\u2019s cookies are untouched", !scope.rows.some((r) => r.cookie.domain.includes("ups")));
const ukScope = cookiesForSite(jar, "www.bbc.co.uk");
check("a .co.uk site does not sweep up every other .co.uk site",
  ukScope.rows.length === 1 && ukScope.rows[0].cookie.domain === ".bbc.co.uk", ukScope.rows.map((r) => r.cookie.domain));
check("the hosts are listed so the button can name them",
  hostsOf(scope.rows).join(",") === "tirerack.com,www.tirerack.com", hostsOf(scope.rows));

console.log("grouping and totals");
const g = byName([
  { name: "_ga", domain: ".a.com" }, { name: "_ga", domain: ".b.com" }, { name: "_ga", domain: ".c.com" },
  { name: "solo", domain: ".a.com" },
]);
check("a name on several domains is grouped", g.length === 1 && g[0].name === "_ga" && g[0].domains.length === 3, g);
check("a name on one domain is not grouped", !g.some((x) => x.name === "solo"));
const rows = [
  { bucket: "family", findings: [{ kind: "family" }], persistent: true, size: 100, cookie: { domain: ".a.com" } },
  { bucket: "plain", findings: [], persistent: false, size: 20, cookie: { domain: ".b.com" } },
  { bucket: "insecure", findings: [{ kind: "insecure" }], persistent: true, size: 30, cookie: { domain: ".a.com" } },
];
const s = summarise(rows);
check("the totals count trackers, insecure, session and sites",
  s.total === 3 && s.trackers === 1 && s.insecure === 1 && s.session === 1 && s.domains === 2 && s.bytes === 150, s);

console.log("\u201cSites\u201d and \u201cunused\u201d must resolve a multi-label suffix to the site, not to the suffix");
// a naive last-two-labels rule answers "co.uk" for both, so the count reads one
// site where there are two, and any .co.uk visit marks every .co.uk cookie seen
const ukRows = [
  { bucket: "plain", findings: [], persistent: true, size: 10, cookie: { domain: ".bbc.co.uk" } },
  { bucket: "plain", findings: [], persistent: true, size: 10, cookie: { domain: "www.itv.co.uk" } },
];
check("two different .co.uk sites count as two, not one", summarise(ukRows).domains === 2, summarise(ukRows).domains);
const ukCookie = { name: "pref", session: false, domain: "bbc.co.uk", expirationDate: NOW / 1000 + 86400 * 400 };
check("a .co.uk cookie is unused when a *different* .co.uk site was visited",
  kinds(run(ukCookie, { visitedHosts: new Set(["shop.itv.co.uk"]) })).includes("unused"));
check("and it is NOT unused when its own site was visited",
  !kinds(run(ukCookie, { visitedHosts: new Set(["www.bbc.co.uk"]) })).includes("unused"));
check("registrable and siteOf agree on a multi-label suffix",
  registrable("sub.bbc.co.uk") === siteOf("sub.bbc.co.uk") && registrable("sub.bbc.co.uk") === "bbc.co.uk");
check("registrable trims subdomains to the site, never to a public suffix",
  registrable(".shop.example.co.uk") === "example.co.uk" && registrable("www.tirerack.com") === "tirerack.com",
  [registrable(".shop.example.co.uk"), registrable("www.tirerack.com")]);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
