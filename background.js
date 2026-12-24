/**
 * Cookie access lives here, behind optional permissions only this file can use.
 *
 * The permissions are asked for in the dashboard, on a click, with the reason
 * shown — and `history` is asked for separately, only when the user turns on the
 * "unused" analysis, because that is the one feature that needs it.
 */
import { examine, bucket, byName, summarise, registrable, cookiesForSite } from "./lib/audit.js";
import { api } from "./lib/browser-api.js";

async function state() {
  const has = async (p) => { try { return await api.permissions.contains(p); } catch (e) { return false; } };
  return {
    cookies: await has({ permissions: ["cookies"], origins: ["<all_urls>"] }),
    history: await has({ permissions: ["history"] }),
  };
}

/** The URL a cookie must be removed through: its own scheme, host and path. */
function cookieUrl(c) {
  const host = String(c.domain || "").replace(/^\./, "");
  const scheme = c.secure ? "https" : "http";
  const path = c.path && c.path.startsWith("/") ? c.path : "/";
  return `${scheme}://${host}${path}`;
}

async function collect({ withHistory = false } = {}) {
  const s = await state();
  if (!s.cookies) return { ok: false, reason: "permission" };

  const raw = await api.cookies.getAll({});
  let visitedHosts = null;
  if (withHistory && s.history) {
    try {
      const items = await api.history.search({ text: "", maxResults: 20000, startTime: 0 });
      visitedHosts = new Set();
      for (const item of items) {
        try { visitedHosts.add(new URL(item.url).hostname.toLowerCase()); } catch (e) { /* skip */ }
      }
    } catch (e) { visitedHosts = null; }
  }

  const now = Date.now();
  const rows = raw.map((c) => {
    const result = examine(c, { now, visitedHosts });
    return {
      key: `${c.storeId || "0"}|${c.domain}|${c.path}|${c.name}`,
      cookie: {
        name: c.name, domain: c.domain, path: c.path, secure: !!c.secure, httpOnly: !!c.httpOnly,
        sameSite: c.sameSite, session: !!c.session, hostOnly: !!c.hostOnly,
        expirationDate: c.expirationDate, valueLength: String(c.value || "").length,
        storeId: c.storeId || "0",
      },
      findings: result.findings,
      bucket: bucket(result.findings),
      size: result.size,
      persistent: result.persistent,
      expiresIn: result.expiresIn,
      url: cookieUrl(c),
    };
  });

  return {
    ok: true,
    granted: s,
    withHistory: !!visitedHosts,
    rows,
    groups: byName(raw.map((c) => ({ name: c.name, domain: c.domain }))).slice(0, 40),
    summary: summarise(rows.map((r) => ({ ...r, cookie: r.cookie }))),
  };
}

async function remove(keys) {
  const s = await state();
  if (!s.cookies) return { ok: false, reason: "permission" };
  const raw = await api.cookies.getAll({});
  const wanted = new Set(keys);
  let removed = 0, failed = 0;
  for (const c of raw) {
    const key = `${c.storeId || "0"}|${c.domain}|${c.path}|${c.name}`;
    if (!wanted.has(key)) continue;
    try {
      const r = await api.cookies.remove({ url: cookieUrl(c), name: c.name, storeId: c.storeId });
      if (r) removed += 1; else failed += 1;
    } catch (e) { failed += 1; }
  }
  return { ok: true, removed, failed };
}

api.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    try {
      switch (msg && msg.type) {
        case "state": reply({ ok: true, ...(await state()) }); return;
        case "collect": reply(await collect({ withHistory: !!msg.withHistory })); return;
        case "remove": reply(await remove(msg.keys || [])); return;
        case "delete-site": reply(await deleteSiteForActiveTab(msg.tabId)); return;
        case "get-click-action": reply({ ok: true, action: await iconClickAction() }); return;
        case "set-click-action": {
          await api.storage.local.set({ iconClickAction: msg.action === "dashboard" ? "dashboard" : "delete" });
          reply({ ok: true, action: await iconClickAction() });
          return;
        }
        case "theme": {
          // a service worker cannot read the toolbar theme itself (no window, no
          // matchMedia); the dashboard can, so it reports it and we remember it
          if (typeof msg.dark === "boolean") {
            try { await api.storage.local.set({ darkTheme: msg.dark }); } catch (e) { /* storage gone */ }
          }
          await applyThemeIcon(typeof msg.dark === "boolean" ? msg.dark : undefined);
          reply({ ok: true });
          return;
        }
        default: reply({ ok: false, error: "unknown message" });
      }
    } catch (e) {
      reply({ ok: false, error: String((e && e.message) || e) });
    }
  })();
  return true;
});

/* ------------------------------------------------------- the toolbar icon -- */

/** The setting: what a plain click does. Default is what this extension is for. */
async function iconClickAction() {
  try { const { iconClickAction } = await api.storage.local.get("iconClickAction"); return iconClickAction || "delete"; }
  catch (e) { return "delete"; }
}

async function badge(text, color) {
  try {
    await api.action.setBadgeText({ text });
    await api.action.setBadgeBackgroundColor({ color });
    if (text) setTimeout(() => { api.action.setBadgeText({ text: "" }).catch(() => {}); }, 2500);
  } catch (e) { /* no toolbar */ }
}

/**
 * Delete every cookie for the site in the active tab — the whole site, its
 * subdomains included, matched on the domain each cookie is stored for.
 *
 * Called from both the icon click and the right-click menu, so the two cannot
 * behave differently. The permission request works from here because an action
 * click IS a user gesture.
 */
async function deleteSiteForActiveTab(explicitTabId) {
  const s = await state();
  if (!s.cookies) {
    let granted = false;
    try { granted = await api.permissions.request({ permissions: ["cookies"], origins: ["<all_urls>"] }); } catch (e) { granted = false; }
    if (!granted) { await badge("—", "#9aa3b0"); return { ok: false, reason: "permission" }; }
  }
  // the icon and the menu pass nothing (the active tab is the answer); an explicit
  // id is what lets a test — or a future per-tab action — call the same function
  const tab = typeof explicitTabId === "number"
    ? await api.tabs.get(explicitTabId).catch(() => null)
    : (await api.tabs.query({ active: true, currentWindow: true }))[0];
  const url = (tab && tab.url) || "";
  if (!/^https?:/i.test(url)) { await badge("—", "#9aa3b0"); return { ok: false, reason: "no address" }; }

  const raw = await api.cookies.getAll({});
  const rows = raw.map((c) => ({ key: `${c.storeId || "0"}|${c.domain}|${c.path}|${c.name}`, cookie: c, raw: c }));
  const { site, rows: mine } = cookiesForSite(rows, new URL(url).hostname);
  let removed = 0;
  for (const r of mine) {
    try {
      const done = await api.cookies.remove({ url: cookieUrl(r.raw), name: r.raw.name, storeId: r.raw.storeId });
      if (done) removed += 1;
    } catch (e) { /* it can go stale between listing and removing */ }
  }
  await badge(String(removed), removed ? "#16a34a" : "#9aa3b0");
  return { ok: true, site, removed, scope: mine.length };
}

api.action.onClicked.addListener(async () => {
  if (await iconClickAction() === "dashboard") { api.runtime.openOptionsPage(); return; }
  await deleteSiteForActiveTab();
});

api.runtime.onInstalled.addListener(async () => {
  // A callback here is Chrome's calling style, but Firefox's browser.contextMenus.removeAll
  // returns a promise and IGNORES a trailing callback — and the bridge deliberately leaves a
  // single-function-argument call untouched (that rule is what keeps addListener working).
  // So with a callback the menus were never created at all in the Zen build. Awaiting the call
  // works in both engines: Chrome MV3 returns a promise here too.
  await api.contextMenus.removeAll();
  api.contextMenus.create({ id: "open-dashboard", title: "Open Cookie Keeper", contexts: ["action"] });
  api.contextMenus.create({ id: "delete-site", title: "Delete this site\u2019s cookies", contexts: ["action"] });
});

api.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === "open-dashboard") api.runtime.openOptionsPage();
  if (info.menuItemId === "delete-site") deleteSiteForActiveTab();
});

const ICONS = { white: {}, black: {} };
for (const variant of ["white", "black"]) for (const size of [16, 48, 128]) ICONS[variant][size] = `icons/${variant}-${size}.png`;
/**
 * Whether the toolbar is dark, asked of whatever engine this runs in.
 *
 * A Chrome MV3 service worker has no `window` and no `matchMedia` at all, so it
 * cannot see the theme itself — `window.matchMedia(...)` threw, the catch kept
 * the `dark = true` default, and the icon was stuck on the white variant,
 * invisible on a light toolbar. A Firefox background *page* can answer. When the
 * engine cannot, the dashboard — a real document — reports it (the "theme"
 * message above) and we remember it in storage.
 */
function engineDark() {
  try {
    const mm = (typeof matchMedia === "function" && matchMedia)
      || (typeof self !== "undefined" && typeof self.matchMedia === "function" && self.matchMedia);
    if (typeof mm === "function") {
      return !!mm.call(typeof self !== "undefined" ? self : undefined, "(prefers-color-scheme: dark)").matches;
    }
  } catch (e) { /* no theme API in this context */ }
  return null;
}

async function storedDark() {
  try { const { darkTheme } = await api.storage.local.get("darkTheme"); return typeof darkTheme === "boolean" ? darkTheme : null; }
  catch (e) { return null; }
}

async function applyThemeIcon(knownDark) {
  let dark = typeof knownDark === "boolean" ? knownDark : engineDark();
  if (dark === null) dark = await storedDark();
  if (dark === null) return;   // cannot know here yet; the manifest icon stands
  try { await api.action.setIcon({ path: dark ? ICONS.white : ICONS.black }); } catch (e) { /* no toolbar */ }
}
api.runtime.onInstalled.addListener(applyThemeIcon);
api.runtime.onStartup.addListener(applyThemeIcon);
