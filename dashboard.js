
import { BUCKETS, registrable, cookiesForSite, hostsOf, siteOf } from "./lib/audit.js";
import { api } from "./lib/browser-api.js";

const $ = (id) => document.getElementById(id);
const send = (msg) => new Promise((resolve) => api.runtime.sendMessage(msg, resolve));
const state = { rows: [], filtered: [], bucket: null, query: "", domain: null, sort: "severity", selected: new Set(), pick: null, groups: [] };

const TONE_ORDER = { bad: 0, warn: 1, muted: 2, info: 3, plain: 4 };
const sevOf = (r) => Math.min(...r.findings.map((f) => ({ high: 0, medium: 1, info: 2 }[f.severity] ?? 3)), 3);

function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k === "html") n.innerHTML = v;
    else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, "");
    else if (v !== false && v != null) n.setAttribute(k, String(v));
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid);
  return n;
}

const expiryLabel = (r) => {
  if (!r.persistent) return "session";
  const d = r.expiresIn;
  if (d < 0) return "expired";
  if (d < 1) return "< 1 day";
  if (d < 30) return `${Math.round(d)} days`;
  if (d < 365) return `${Math.round(d / 30)} months`;
  const years = d / 365;
  return `${years < 10 ? Math.round(years * 10) / 10 : Math.round(years)} years`;
};
const bytes = (n) => (n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);
const favicon = (domain) => {
  const host = String(domain || "").replace(/^\./, "");
  try { return api.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent("https://" + host + "/")}&size=32`); } catch (e) { return ""; }
};

/* ------------------------------------------------------------------ render -- */
function renderStats() {
  const s = state.summary || {};
  $("stats").replaceChildren(
    el("div", { class: "stat" }, el("span", { text: "Cookies" }), el("b", { text: String(s.total || 0) })),
    el("div", { class: "stat bad" }, el("span", { text: "Trackers" }), el("b", { text: String(s.trackers || 0) })),
    el("div", { class: "stat bad" }, el("span", { text: "Insecure" }), el("b", { text: String(s.insecure || 0) })),
    el("div", { class: "stat warn" }, el("span", { text: "Unused" }), el("b", { text: s.unused || 0 })),
    el("div", { class: "stat muted" }, el("span", { text: "Session only" }), el("b", { text: String(s.session || 0) })),
    el("div", { class: "stat muted" }, el("span", { text: "Stored" }), el("b", { text: bytes(s.bytes || 0) })),
    el("div", { class: "stat muted" }, el("span", { text: "Sites" }), el("b", { text: String(s.domains || 0) })),
  );
}

function renderChips() {
  const counts = new Map();
  for (const r of state.rows) counts.set(r.bucket, (counts.get(r.bucket) || 0) + 1);
  const chips = [];

  // an active domain filter is visible and clearable, and sits before the rest
  if (state.domain) {
    const n = state.rows.filter((r) => siteOf(r.cookie.domain) === state.domain).length;
    chips.push(el("button", { class: "chip domain", "aria-pressed": "true",
      title: "Showing one domain only \u2014 click to clear",
      onclick: () => { state.domain = null; render(); } },
      `Domain: ${state.domain}`, el("span", { class: "n", text: String(n) }), el("span", { class: "x", text: "\u2715" })));
    chips.push(el("span", { class: "chip-divider" }));
  }

  chips.push(el("button", { class: "chip", "aria-pressed": state.bucket === null && !state.domain ? "true" : "false",
    onclick: () => { state.bucket = null; render(); } },
    "All", el("span", { class: "n", text: String(state.rows.length) })));

  for (const key of Object.keys(BUCKETS).filter((k) => k !== "plain")) {
    if (!counts.get(key)) continue;
    chips.push(el("button", { class: "chip", "aria-pressed": state.bucket === key ? "true" : "false", title: BUCKETS[key].blurb,
      onclick: () => { state.bucket = state.bucket === key ? null : key; render(); } },
      BUCKETS[key].label, el("span", { class: "n", text: String(counts.get(key)) })));
  }
  $("chips").replaceChildren(...chips);
}

function renderRows() {
  const q = state.query.toLowerCase();
  let rows = state.rows.filter((r) => (!state.bucket || r.bucket === state.bucket));
  if (state.domain) rows = rows.filter((r) => siteOf(r.cookie.domain) === state.domain);
  if (q) rows = rows.filter((r) => r.cookie.name.toLowerCase().includes(q) || r.cookie.domain.toLowerCase().includes(q)
    || r.findings.some((f) => (f.title + " " + f.why).toLowerCase().includes(q)));
  const cmp = {
    severity: (a, b) => sevOf(a) - sevOf(b) || b.size - a.size,
    size: (a, b) => b.size - a.size,
    domain: (a, b) => a.cookie.domain.localeCompare(b.cookie.domain),
    expiry: (a, b) => (a.expiresIn ?? Infinity) - (b.expiresIn ?? Infinity),
    name: (a, b) => a.cookie.name.localeCompare(b.cookie.name),
  }[state.sort];
  rows = [...rows].sort(cmp);
  state.filtered = rows;
  $("count").textContent = state.domain
    ? `${rows.length} from ${state.domain} (of ${state.rows.length} in total)`
    : `${rows.length} of ${state.rows.length} cookies`;
  $("empty").hidden = rows.length > 0;

  const body = $("rows");
  body.replaceChildren(...rows.map((r) => {
    const tone = BUCKETS[r.bucket] ? BUCKETS[r.bucket].tone : "muted";
    const tr = el("tr", { "aria-selected": state.pick === r.key ? "true" : "false", onclick: () => { state.pick = r.key; render(); },
      onkeydown: (e) => { if (e.key === "Enter") { state.pick = r.key; render(); } }, tabindex: 0 },
      el("td", { class: "tonecell" }, el("span", { class: "tone", style: `background: var(--${tone === "bad" ? "bad" : tone === "warn" ? "warn" : "muted"})` })),
      el("td", {},
        el("input", { type: "checkbox", checked: state.selected.has(r.key), "aria-label": "select " + r.cookie.name,
          onclick: (e) => { e.stopPropagation(); if (e.target.checked) state.selected.add(r.key); else state.selected.delete(r.key); render(); } }),
        " ", el("span", { class: "cname", text: r.cookie.name })),
      el("td", { class: "cdomain", title: `Show every cookie from ${siteOf(r.cookie.domain)}`,
        onclick: (e) => { e.stopPropagation(); state.domain = siteOf(r.cookie.domain); state.pick = null; render(); } },
        ...(favicon(r.cookie.domain) ? [el("img", { src: favicon(r.cookie.domain), width: 14, height: 14, style: "vertical-align:-2px;margin-right:6px", alt: "" })] : []),
        r.cookie.domain.replace(/^\./, "")),
      el("td", {},
        el("span", { class: "pill " + (r.cookie.secure ? "on" : "off"), text: "Secure" }),
        el("span", { class: "pill " + (r.cookie.httpOnly ? "on" : "off"), text: "HttpOnly" }),
        el("span", { class: "pill", text: r.cookie.sameSite === "unspecified" ? "SameSite —" : String(r.cookie.sameSite).replace("_", " ") })),
      el("td", { class: "num", text: bytes(r.size) }),
      el("td", { class: "num", text: expiryLabel(r) }));
    return tr;
  }));
}

/**
 * "Delete everything for this website." Built as a node BEFORE the panel is
 * replaced — building it as an argument to replaceChildren appends it and then
 * erases it in the same call, which is how this button first shipped invisible.
 */
function siteBlock(r) {
  const scope = cookiesForSite(state.rows, r.cookie.domain);
  if (scope.rows.length < 2) return null;
  const hosts = hostsOf(scope.rows);
  const btn = el("button", { class: "btn danger", text: `Delete all ${scope.rows.length} cookies for ${scope.site}` });
  btn.addEventListener("click", async () => {
    if (!btn.dataset.armed) {
      btn.dataset.armed = "1";
      btn.textContent = `Really delete ${scope.rows.length} for ${scope.site}?`;
      setTimeout(() => { delete btn.dataset.armed; btn.textContent = `Delete all ${scope.rows.length} cookies for ${scope.site}`; }, 4000);
      return;
    }
    btn.disabled = true;
    const res = (await send({ type: "remove", keys: scope.rows.map((x) => x.key) })) || {};
    state.pick = null;
    await load();
    flash(res.ok ? `Deleted ${res.removed} cookies for ${scope.site}.` : "Could not delete them.", res.ok);
  });
  return el("div", { style: "margin-top:12px" },
    el("div", { class: "actions" },
      el("button", { class: "btn", text: `Show all ${scope.rows.length} cookies from ${scope.site}`,
        title: `Filters the list to this domain and its subdomains (${hosts.join(", ")})`,
        onclick: () => { state.domain = scope.site; state.pick = null; render(); } }),
      btn),
    el("p", { class: "small muted", style: "margin-top:6px", text: `Covers ${hosts.join(", ")} — ${scope.rows.length} cookies in total.` }));
}

function renderDetail() {
  const r = state.rows.find((x) => x.key === state.pick);
  const box = $("detail");
  if (!r) {
    box.replaceChildren(el("p", { class: "muted", text: "Pick a cookie to see exactly why it is flagged — every finding names its evidence." }));
    return;
  }
  const b = BUCKETS[r.bucket];
  box.replaceChildren(
    el("h3", { text: r.cookie.name }),
    el("div", { class: "who", text: `${r.cookie.domain.replace(/^\./, "")}${r.cookie.path} · ${bytes(r.size)} · ${expiryLabel(r)} · ${b ? b.label : "Everyday"}` }),
    el("h2", { text: "Why you are seeing this", style: "margin-top:14px" }),
    ...r.findings.map((f) => el("div", { class: "finding" },
      el("span", { class: "dot " + (f.severity === "high" ? "bad" : f.severity === "medium" ? "warn" : f.severity === "info" ? "info" : "muted") }),
      el("div", {}, el("b", { text: f.title }), el("p", { text: f.why })))),
    siteBlock(r),
    el("div", { class: "actions" },
      el("button", { class: "btn danger", text: "Delete this cookie", onclick: async (e) => {
        e.target.disabled = true;
        const res = (await send({ type: "remove", keys: [r.key] })) || {};
        e.target.disabled = false;
        state.pick = null;
        await load();
        flash(res.ok ? `Deleted ${r.cookie.name}.` : "Could not delete it.", res.ok);
      } })),
    el("p", { class: "small muted", style: "margin-top:10px", text: r.cookie.secure === false
      ? "This one is not encrypted in transit, so deleting it is a straight win."
      : "Deleting a cookie cannot be undone, and the site will simply set it again next time you visit." }),
  );
}

function renderGroups() {
  const groups = state.groups || [];
  $("repeats-card").hidden = groups.length === 0;
  const max = Math.max(1, ...groups.map((g) => g.domains.length));
  $("repeats").replaceChildren(...groups.slice(0, 12).map((g) => el("div", { class: "repeat" },
    el("span", { class: "nm", text: g.name }),
    el("span", { class: "bar" }, el("i", { style: `width:${(g.domains.length / max) * 100}%` })),
    el("span", { class: "n", text: `${g.domains.length} domains` }),
    el("button", { class: "btn", text: "Delete all", onclick: async () => {
      const keys = state.rows.filter((r) => r.cookie.name === g.name).map((r) => r.key);
      const res = (await send({ type: "remove", keys })) || {};
      await load();
      flash(res.ok ? `Deleted ${res.removed} “${g.name}” cookies.` : "Could not delete them.", res.ok);
    } }))));
}

function flash(text, ok = true) {
  $("subtitle").textContent = text;
  $("subtitle").style.color = ok ? "" : "var(--bad)";
  setTimeout(() => { $("subtitle").textContent = "Your cookies, and what is actually known about each one."; $("subtitle").style.color = ""; }, 4000);
}

function render() {
  renderStats();
  renderChips();
  renderRows();
  renderDetail();
  renderGroups();
  $("delete-selected").disabled = state.selected.size === 0;
  $("delete-selected").textContent = state.selected.size
    ? `Delete ${state.selected.size} selected` : "Delete selected";
  // the select-all box must follow the selection, not remember the last click: after a delete
  // (or a filter change) the rows it stood for are gone, and a still-checked box claims a
  // selection that no longer exists.
  const all = $("all");
  all.checked = state.filtered.length > 0 && state.filtered.every((r) => state.selected.has(r.key));
  all.indeterminate = !all.checked && state.filtered.some((r) => state.selected.has(r.key));
}

/* -------------------------------------------------------------------- load -- */
async function load(withHistory = false) {
  const res = await send({ type: "collect", withHistory });
  if (!res || !res.ok) {
    if (res && res.reason === "permission") { $("gate").hidden = false; $("report").hidden = true; return; }
    flash((res && res.error) || "Could not read the cookie store.", false);
    return;
  }
  $("gate").hidden = true;
  $("report").hidden = false;
  state.rows = res.rows;
  state.groups = res.groups;
  state.summary = res.summary;
  state.selected = new Set([...state.selected].filter((k) => res.rows.some((r) => r.key === k)));
  $("analyse").hidden = false;
  $("analyse").textContent = res.withHistory ? "Unused analysis on" : "Find unused cookies";
  render();
}

/* ------------------------------------------------------------------- events -- */
$("allow").addEventListener("click", async () => {
  $("gate-status").textContent = "Asking…";
  try {
    const granted = await api.permissions.request({ permissions: ["cookies"], origins: ["<all_urls>"] });
    if (!granted) { $("gate-status").textContent = "Declined — nothing can be read without it."; return; }
    $("gate-status").textContent = "";
    await load();
  } catch (e) { $("gate-status").textContent = String(e.message || e); }
});

$("analyse").addEventListener("click", async () => {
  const has = await api.permissions.contains({ permissions: ["history"] });
  if (!has) {
    $("subtitle").textContent = "“Unused” needs your history — asking now.";
    const granted = await api.permissions.request({ permissions: ["history"] });
    if (!granted) { flash("History declined, so unused cookies cannot be identified.", false); return; }
  }
  await load(true);
});

$("refresh").addEventListener("click", () => load(state.summary && state.summary.unused > 0));
$("search").addEventListener("input", (e) => { state.query = e.target.value; render(); });
$("sort").addEventListener("change", (e) => { state.sort = e.target.value; render(); });
$("all").addEventListener("change", (e) => {
  if (e.target.checked) for (const r of state.filtered) state.selected.add(r.key);
  else state.selected.clear();
  render();
});
$("delete-selected").addEventListener("click", async (e) => {
  const btn = e.target;
  if (!btn.dataset.armed) {
    btn.dataset.armed = "1";
    btn.textContent = `Really delete ${state.selected.size}?`;
    setTimeout(() => { delete btn.dataset.armed; render(); }, 4000);
    return;
  }
  btn.disabled = true;
  const res = (await send({ type: "remove", keys: [...state.selected] })) || {};
  state.selected.clear();
  delete btn.dataset.armed;
  await load();
  flash(res.ok ? `Deleted ${res.removed} cookies.${res.failed ? ` ${res.failed} could not be removed.` : ""}` : "Could not delete them.", res.ok);
});
$("export").addEventListener("click", () => {
  // a report, not a backup: values are deliberately left out
  const payload = { exported: new Date().toISOString(), note: "Cookie Keeper report — cookie values are not included.", cookies: state.rows.map((r) => ({
    name: r.cookie.name, domain: r.cookie.domain, path: r.cookie.path, secure: r.cookie.secure,
    httpOnly: r.cookie.httpOnly, sameSite: r.cookie.sameSite, size: r.size,
    expires: r.persistent ? new Date(r.cookie.expirationDate * 1000).toISOString() : null,
    bucket: r.bucket, findings: r.findings.map((f) => ({ title: f.title, why: f.why })),
  })) };
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
  const a = el("a", { href: url, download: `cookie-keeper-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  flash("Exported a report — cookie values are not in it.");
});

$("iconClick").addEventListener("change", async (e) => {
  const res = (await send({ type: "set-click-action", action: e.target.value })) || {};
  if (!res.ok) { flash("Could not change the icon click behaviour.", false); return; }
  flash(res.action === "delete" ? "A click on the icon now deletes this site's cookies." : "A click on the icon now opens this dashboard.");
});

/* The toolbar theme can only be read from a document — a service worker has no
   window and no matchMedia. Report ours now, and again whenever it changes. */
function reportTheme() {
  let dark = true;
  try { dark = matchMedia("(prefers-color-scheme: dark)").matches; } catch (e) { return; }
  send({ type: "theme", dark });
}
reportTheme();
try { matchMedia("(prefers-color-scheme: dark)").addEventListener("change", reportTheme); } catch (e) { /* no media API */ }

(async () => {
  const click = await send({ type: "get-click-action" });
  if (click && click.ok) $("iconClick").value = click.action;
  const s = await send({ type: "state" });
  if (!s || !s.ok || !s.cookies) { $("gate").hidden = false; return; }
  await load(false);
})();

/* The version comes from the manifest rather than being typed here: a hard-coded string goes
   stale, which is exactly how this extension ended up behind its own changelog. */
(function stampVersion() {
  try {
    const v = api.runtime.getManifest().version;
    const el = document.createElement("div");
    el.className = "muted small";
    el.style.cssText = "margin-top:10px;opacity:.75";
    el.textContent = "v" + v + " · local only, no accounts, no telemetry";
    (document.querySelector("footer") || document.body).append(el);
  } catch (e) { /* no manifest access: leave it unstamped rather than lie */ }
})();
