/**
 * The callback bridge in lib/browser-api.js.
 *
 * Every caller in this tree uses Chrome's callback style. Firefox's `browser.*` returns
 * promises and ignores a trailing callback, so before this bridge the Zen build would
 * hang on every message (dashboard never resolves, context menus never created). These
 * checks pin the bridge, and pin that Chrome's own behaviour is untouched.
 *   node test_browser_api.mjs
 */
import { api } from "../lib/browser-api.js";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

// jsdom is declared in package.json. A fresh clone has no node_modules, so
// install the declared dependencies on demand — this suite must run from a
// bare clone with nothing but Node.js.
try { await import("jsdom"); }
catch (e) {
  if (e && e.code !== "ERR_MODULE_NOT_FOUND") throw e;
  console.log("  jsdom is not installed — installing dependencies (npm install --no-save)");
  const r = spawnSync("npm", ["install", "--no-save", "--no-audit", "--no-fund"],
    { cwd: resolve(new URL("..", import.meta.url).pathname), stdio: "inherit" });
  if (r.status !== 0) { console.error("  npm install failed — cannot run this suite"); process.exit(1); }
}

let passed = 0, failed = 0;
const check = (name, ok, detail) => {
  if (ok) { passed += 1; console.log("  ok   " + name); }
  else { failed += 1; console.log("  FAIL " + name + (detail === undefined ? "" : "  got: " + JSON.stringify(detail))); }
};
const tick = () => new Promise((r) => setTimeout(r, 0));

/* --- Firefox: promise-based namespace, callers use callbacks --- */
let seen = null;
globalThis.browser = {
  runtime: {
    sendMessage: (msg) => { seen = msg; return Promise.resolve({ ok: true, echo: msg.type }); },
    onMessage: { addListener: (fn) => { globalThis.__listener = fn; } },
  },
  tabs: { query: () => Promise.resolve([{ id: 1 }]) },
  permissions: {
    contains: () => Promise.resolve(true),
    request: () => Promise.resolve(false),
  },
  storage: {
    local: {
      get: (keys) => Promise.resolve({ theme: "dark", keys }),
      set: (o) => Promise.resolve(o),
    },
  },
  cookies: { Cookie: function Cookie() {} },   // an engine-exposed constructor
};
delete globalThis.chrome;

let got = "not called";
api.runtime.sendMessage({ type: "state" }, (r) => { got = r; });
await tick(); await tick();
check("Firefox: a trailing callback is fed from the promise", got && got.echo === "state", got);
check("Firefox: the message really reached the engine", seen && seen.type === "state", seen);

let perms = null;
api.permissions.contains({ origins: ["https://x/*"] }, (yes) => { perms = yes; });
await tick(); await tick();
check("Firefox: permissions.contains bridges too", perms === true, perms);

let req = null;
api.permissions.request({ permissions: ["browsingData"] }, (ok) => { req = ok; });
await tick(); await tick();
check("Firefox: permissions.request bridges too", req === false, req);

/* three levels deep (storage.local.get) — the proxy must be recursive, not one-deep */
let deep = null;
api.storage.local.get(["theme"], (r) => { deep = r; });
await tick(); await tick();
check("Firefox: a three-level nested method bridges (storage.local.get)",
  deep && deep.theme === "dark", deep);

/* the `has` trap reports engine members (code guards on `if (api.x)`) */
check("Firefox: `in` sees an engine namespace", "tabs" in api && "storage" in api);
check("Firefox: `in` is false for something the engine lacks", !("nope" in api));

/* addListener takes a function as its ONLY argument — it must not be treated as a callback */
globalThis.__listener = null;
const fn = () => {};
api.runtime.onMessage.addListener(fn);
check("Firefox: addListener is passed through, not swallowed as a callback", globalThis.__listener === fn);

/* promise-style callers keep working */
const tabs = await api.tabs.query({});
check("Firefox: awaiting a call still returns the promise result", tabs && tabs[0].id === 1, tabs);

/* a rejection still reaches the caller, AND the callback is told (undefined) */
globalThis.browser.runtime.sendMessage = () => Promise.reject(new Error("worker gone"));
let threw = false, cbAfterReject = "not-called";
api.runtime.sendMessage({ type: "x" }, (r) => { cbAfterReject = r; }).catch(() => { threw = true; });
await tick(); await tick();
check("Firefox: a rejected call still rejects for the caller", threw);
check("Firefox: the callback is told on rejection (called with undefined)", cbAfterReject === undefined, cbAfterReject);

/* A namespace-exposed CONSTRUCTOR (chrome.cookies.Cookie) is a function, so the
   Firefox bridge wraps it in an arrow function and it stops being constructable.
   Latent — nothing in this tree calls `new` on an engine type — but pinned here so
   the cross-engine difference is visible rather than discovered in the field. */
let ctorOk = true;
try { new api.cookies.Cookie(); } catch (e) { ctorOk = false; }
check("Firefox: an engine constructor is handed back non-constructable (latent limitation)",
  ctorOk === false);

/* --- Chrome: callback-based namespace, behaviour unchanged --- */
delete globalThis.browser;
globalThis.chrome = {
  runtime: { sendMessage: (msg, cb) => { cb({ ok: true, chrome: true }); return undefined; } },
  tabs: { query: (q, cb) => { cb([{ id: 2 }]); } },
};
let chromeGot = null;
api.runtime.sendMessage({ type: "state" }, (r) => { chromeGot = r; });
check("Chrome: the native callback path is untouched", chromeGot && chromeGot.chrome === true, chromeGot);

let chromeTabs = null;
api.tabs.query({}, (t) => { chromeTabs = t; });
check("Chrome: a two-argument callback call still works", chromeTabs && chromeTabs[0].id === 2, chromeTabs);

/* --- no browser at all (Node, pure unit tests) --- */
delete globalThis.chrome;
check("no engine: api.runtime is undefined rather than throwing", api.runtime === undefined);
check("no engine: a nested lookup is undefined too", api.permissions === undefined);

/* ============================================================================
 * Driving the extension's OWN modules under a promise-only Firefox namespace.
 *
 * The bridge fixes multi-argument callback calls. It deliberately leaves a
 * single-function-argument call untouched — that rule is what keeps
 * `addListener(fn)` working — so a call site that hands a lone callback to a
 * promise-only method (`contextMenus.removeAll(cb)`) is NOT bridged and would
 * silently do nothing in Zen. These checks import the real background.js and
 * the real dashboard.js against a fake promise-only `browser`, so such a call
 * site fails here instead of in the user's browser.
 * ========================================================================== */

/* ---- background.js: the menus, and the onMessage reply contract ---- */
delete globalThis.chrome;
const installed = [];
const menus = [];
let removeAllArgs = null;
let messageListener = null;
globalThis.browser = {
  runtime: {
    onMessage: { addListener: (fn) => { messageListener = fn; } },
    onInstalled: { addListener: (fn) => { installed.push(fn); } },
    onStartup: { addListener: () => {} },
    openOptionsPage: () => {},
    sendMessage: (msg) => Promise.resolve({ ok: true, echo: msg && msg.type }),
  },
  action: {
    onClicked: { addListener: () => {} },
    setBadgeText: () => Promise.resolve(),
    setBadgeBackgroundColor: () => Promise.resolve(),
    setIcon: () => Promise.resolve(),
  },
  contextMenus: {
    removeAll: (...args) => { removeAllArgs = args; return Promise.resolve(); },
    create: (opts) => { menus.push(opts); return Promise.resolve(); },
    onClicked: { addListener: () => {} },
  },
  storage: { local: { get: () => Promise.resolve({}), set: () => Promise.resolve() } },
  permissions: { contains: () => Promise.resolve(true), request: () => Promise.resolve(false) },
  cookies: { getAll: () => Promise.resolve([]), remove: () => Promise.resolve(null) },
  history: { search: () => Promise.resolve([]) },
  tabs: { query: () => Promise.resolve([]), get: () => Promise.resolve(null) },
};
await import("../background.js");

// onInstalled fires on install and on update — the two icon menus must be created there
for (const fn of installed) fn({ reason: "install" });
await tick(); await tick(); await tick();
check("Firefox: the real background.js creates its context menus on onInstalled",
  menus.map((m) => m.id).sort().join(",") === "delete-site,open-dashboard", menus.map((m) => m.id));
check("Firefox: removeAll is called with no trailing callback the engine would ignore",
  removeAllArgs !== null && removeAllArgs.length === 0, removeAllArgs);

// the reply contract: sendResponse + return true — Firefox honours this too, so it is left alone
let reply = null;
const returned = messageListener({ type: "get-click-action" }, {}, (r) => { reply = r; });
check("Firefox: the onMessage listener returns true (keeps the reply channel open)", returned === true, returned);
await tick(); await tick();
check("Firefox: and it replies through sendResponse", reply && reply.ok === true && reply.action === "delete", reply);

/* ---- dashboard.js: the send() helper, a missing reply, and the select-all box ---- */
const { JSDOM } = await import("jsdom");
const { readFileSync } = await import("node:fs");
const { fileURLToPath } = await import("node:url");
const { dirname, join: pjoin } = await import("node:path");

const rejections = [];
process.on("unhandledRejection", (e) => rejections.push(String((e && e.message) || e)));

let html = readFileSync(pjoin(dirname(fileURLToPath(import.meta.url)), "../dashboard.html"), "utf8");
html = html.replace(/<script[\s\S]*?<\/script>/g, "");          // jsdom runs no ES modules
const dom = new JSDOM(html, { url: "chrome-extension://ck/dashboard.html", runScripts: "outside-only" });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });

const ckRows = ["_ga", "IDE", "session_id"].map((name, i) => ({
  key: `example.com|/|${name}`, bucket: i === 1 ? "family" : "plain", size: 40 + i, persistent: true, expiresIn: 100,
  cookie: { name, domain: "example.com", path: "/", secure: true, httpOnly: true, sameSite: "lax",
    session: false, hostOnly: true, expirationDate: Date.now() / 1000 + 86400 * 100, valueLength: 3, storeId: "0" },
  findings: [{ kind: "family", severity: "medium", title: "Analytics cookie", why: "name matches the family" }],
  url: "https://example.com/",
}));
let replyMissing = false;
const router = (msg) => {
  if (replyMissing && msg.type === "remove") return undefined;   // the reply that never comes
  switch (msg.type) {
    case "get-click-action": return { ok: true, action: "delete" };
    case "state": return { ok: true, cookies: true, history: false };
    case "collect": return { ok: true, granted: { cookies: true }, withHistory: false, rows: ckRows, groups: [],
      summary: { total: ckRows.length, trackers: 1, insecure: 0, unused: 0, session: 0, bytes: 120, domains: 1 } };
    case "remove": return { ok: true, removed: (msg.keys || []).length, failed: 0 };
    case "set-click-action": return { ok: true, action: msg.action };
    case "theme": return { ok: true };
    default: return { ok: false, error: "unknown" };
  }
};
globalThis.browser = {
  runtime: {
    sendMessage: (msg) => Promise.resolve().then(() => router(msg)),
    getURL: (p) => "chrome-extension://ck/" + p,
    onMessage: { addListener: () => {} },
  },
  permissions: { contains: () => Promise.resolve(true), request: () => Promise.resolve(true) },
};

await import("../dashboard.js");
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
await settle();

check("dashboard: the real module renders its rows (send() resolved through the bridge)",
  document.querySelectorAll("#rows tr").length === ckRows.length, document.querySelectorAll("#rows tr").length);

const allBox = document.getElementById("all");
const delBtn = document.getElementById("delete-selected");

// select all, then deselect one row: the box must track the selection, not the last click
allBox.checked = true;
allBox.dispatchEvent(new dom.window.Event("change"));
await settle(20);
check("dashboard: checking select-all selects every visible row", allBox.checked === true, allBox.checked);
const rowBox = document.querySelector("#rows tr input[type=checkbox]");
rowBox.checked = false;
rowBox.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
await settle(20);
check("dashboard: render() clears the select-all box once a row is deselected",
  allBox.checked === false, allBox.checked);

// the canonical repro: delete the whole selection; afterwards nothing is selected and the box must clear
allBox.checked = true;
allBox.dispatchEvent(new dom.window.Event("change"));
await settle(20);
delBtn.click();                                   // arms
await settle(30);
delBtn.click();                                   // commits
await settle(60);
check("dashboard: after deleting the selection, render() resets the select-all box",
  allBox.checked === false, allBox.checked);

// a missing reply (worker error / port closed with no response) must not crash a handler
replyMissing = true;
allBox.checked = true;
allBox.dispatchEvent(new dom.window.Event("change"));   // re-selects and re-enables the button
await settle(20);
const before = rejections.length;
delBtn.click();                                   // arms
await settle(30);
delBtn.click();                                   // commits — send() resolves undefined
await settle(60);
check("dashboard: a delete whose reply is missing does not crash the handler",
  rejections.length === before, rejections.slice(before));
check("dashboard: and it reports the failure instead of silently doing nothing",
  /Could not/.test(document.getElementById("subtitle").textContent),
  document.getElementById("subtitle").textContent);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
