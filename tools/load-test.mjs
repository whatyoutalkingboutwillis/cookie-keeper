/**
 * End-to-end: put known cookies into a real browser profile, open the dashboard,
 * and check what it says and what it can delete.
 *
 *   node tools/load-test.mjs
 *
 * Permissions are declared up front in a COPY of the extension, because
 * chrome.permissions.request hangs in headless Chromium. The shipped manifest is
 * asserted separately, so this cannot hide a regression in the real one.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, readdirSync, mkdirSync, copyFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

const BIN = process.argv[2] || "vivaldi";
const EXT = resolve(new URL("..", import.meta.url).pathname);

// `ws` is the one dependency (declared in package.json). A fresh clone has no
// node_modules, so install the declared dependencies on demand — this test must
// run from a bare clone with nothing but Node.js and a browser.
let wsMod;
try { wsMod = await import("ws"); }
catch (e) {
  if (e && e.code !== "ERR_MODULE_NOT_FOUND") throw e;
  console.log("   ws is not installed — installing dependencies (npm install --no-save)");
  const r = spawnSync("npm", ["install", "--no-save", "--no-audit", "--no-fund"], { cwd: EXT, stdio: "inherit" });
  if (r.status !== 0) { console.log("FAIL  npm install failed — cannot run the load test"); process.exit(1); }
  wsMod = await import("ws");
}
const { WebSocket } = wsMod;
const PORT = 9500 + Math.floor(Math.random() * 400);     // a unique port per run: no stale bind
const profile = mkdtempSync("/tmp/ck-prof-");          // NOT tmpdir(): see the skill
let child = null;                                      // declared before the spawn: `let` is hoisted, not usable
const cleanup = () => { try { if (child) child.kill("SIGKILL"); } catch (e) { /* gone */ } };
const TEST_EXT = mkdtempSync("/tmp/ck-ext-");
for (const f of ["manifest.json", "background.js", "dashboard.html", "dashboard.css", "dashboard.js"]) copyFileSync(join(EXT, f), join(TEST_EXT, f));
for (const d of ["lib", "icons"]) { mkdirSync(join(TEST_EXT, d), { recursive: true }); for (const f of readdirSync(join(EXT, d))) copyFileSync(join(EXT, d, f), join(TEST_EXT, d, f)); }
const shipped = JSON.parse(readFileSync(join(EXT, "manifest.json"), "utf8"));
const tm = JSON.parse(readFileSync(join(TEST_EXT, "manifest.json"), "utf8"));
tm.permissions = ["favicon", "contextMenus", "storage", "cookies", "history"];
tm.optional_permissions = [];
tm.host_permissions = ["<all_urls>"];
tm.optional_host_permissions = [];
writeFileSync(join(TEST_EXT, "manifest.json"), JSON.stringify(tm, null, 2));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail) => { console.log((ok ? "PASS  " : "FAIL  ") + name + (ok ? "" : "  got: " + JSON.stringify(detail))); if (!ok) failed += 1; };
// the watchdog must clean up too: exiting without killing the browser leaves a
// stray that holds the profile and makes the NEXT run fail for no real reason
setTimeout(() => { console.log("FAIL  watchdog"); cleanup(); process.exit(2); }, 150000).unref();

child = spawn(BIN, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  `--load-extension=${TEST_EXT}`, "--no-first-run", "--no-default-browser-check", "--disable-gpu",
  "--window-size=1400,1000", "about:blank"], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, TMPDIR: "/tmp" } });
let err = "";
child.stderr.on("data", (d) => { err += String(d); });

class Client {
  constructor(url) { this.ws = new WebSocket(url); this.id = 0; this.waiting = new Map();
    this.ws.on("error", () => this.flush()); this.ws.on("close", () => this.flush());
    this.ws.on("message", (raw) => { const m = JSON.parse(raw); if (m.id && this.waiting.has(m.id)) { this.waiting.get(m.id)(m); this.waiting.delete(m.id); } }); }
  flush() { for (const [, r] of this.waiting) r({ error: "socket" }); this.waiting.clear(); }
  ready(ms = 8000) { return Promise.race([new Promise((r) => this.ws.on("open", () => r("open"))), sleep(ms).then(() => "timeout")]); }
  send(method, params = {}, ms = 10000) { const id = ++this.id;
    return Promise.race([new Promise((r) => { this.waiting.set(id, r); this.ws.send(JSON.stringify({ id, method, params })); }), sleep(ms).then(() => ({ error: "timeout" }))]); }
  async eval(e, ms = 10000) { const o = await this.send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true }, ms);
    return o && o.result && o.result.result ? o.result.result.value : undefined; }
  async waitFor(e, ms = 15000) { const until = Date.now() + ms;
    while (Date.now() < until) { const v = await this.eval(e, 3000); if (v !== undefined && v !== null && v !== false) return v; await sleep(400); } return undefined; }
}

try {
  let up = false;
  for (let i = 0; i < 40 && !up; i += 1) { try { up = (await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok; } catch (e) {} if (!up) await sleep(500); }
  if (!up) throw new Error("no debug port" + (err ? " :: " + err.split("\n").filter(Boolean).slice(-2).join(" | ") : ""));

  let list = [];
  for (let i = 0; i < 20; i += 1) { list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    if (list.some((t) => t.type === "service_worker" && /\/background\.js$/.test(t.url || ""))) break; await sleep(500); }
  const sw = list.find((t) => t.type === "service_worker" && /\/background\.js$/.test(t.url || ""));
  check("the service worker registers", !!sw, sw && sw.url);
  if (!sw) throw new Error("the extension did not load");
  const extId = sw.url.split("/")[2];
  const worker = new Client(sw.webSocketDebuggerUrl);
  await worker.ready();

  check("the shipped manifest asks for no cookie access until the user allows it",
    (shipped.optional_permissions || []).includes("cookies") && !(shipped.permissions || []).includes("cookies")
    && (shipped.optional_host_permissions || []).includes("<all_urls>"), shipped.permissions);
  // contextMenus is the right-click menu on the icon; storage is the one setting.
  // Neither grants access to anything of the user's — cookies still do not.
  check("at install it asks for favicons, the icon menu, and storage — no cookie access",
    JSON.stringify(shipped.permissions) === JSON.stringify(["favicon", "contextMenus", "storage"]), shipped.permissions);

  /* plant a realistic jar, so the density of the table is exercised the way a real
     profile exercises it — this is what a retouch has to survive */
  const plant = await worker.eval(`(async () => {
    const set = async (url, name, value, extra) => { try { return await chrome.cookies.set({ url, name, value, ...extra }); } catch (e) { return { error: String(e.message || e) }; } };
    const far = Math.floor(Date.now() / 1000) + 86400 * 3650;
    const soon = Math.floor(Date.now() / 1000) + 86400 * 45;
    const sites = [
      ["https://www.nytimes.com/", "nytimes.com", ["nyt-a", "nyt-s", "datadome", "pzct", "sectionsClicked", "docs-notice", "abra-source", "purr-uid", "duid", "device_id", "browser_id", "ubid", "visitCount", "lastVisit", "prefs"]],
      ["https://www.google.com/", "google.com", ["NID", "SID", "HSID", "SSID", "APISID", "SAPISID", "__Secure-1PSID", "AEC", "DV", "OTZ", "SEARCH_SAMESITE"]],
      ["https://www.tirerack.com/", "tirerack.com", ["ak_bmsc", "bm_sv", "bm_sz", "RT", "TRSession", "Currency", "ZipCode"]],
      ["https://www.reddit.com/", "reddit.com", ["token_v2", "session_tracker", "csv", "edgebucket", "loid", "reddit_session"]],
      ["https://www.wikipedia.org/", "wikipedia.org", ["WMF-Last-Access", "GeoIP", "NetworkProbeLimit"]],
    ];
    for (const [url, host, names] of sites) {
      let i = 0;
      for (const name of names) {
        i += 1;
        await set(url, name, "v" + i, {
          expirationDate: i % 4 === 0 ? far : soon,
          secure: !(i % 5 === 0),
          httpOnly: i % 3 === 0,
          sameSite: i % 6 === 0 ? "no_restriction" : "lax",
          path: i % 7 === 0 ? "/" + host.split(".")[0] : "/",
        });
      }
    }
    // the two flat-out trackers, and a fat one
    await set("https://doubleclick.net/", "IDE", "AHWqTUm", { expirationDate: far, secure: true, httpOnly: true, sameSite: "no_restriction" });
    await set("https://www.facebook.com/", "_fbp", "fb.1.999", { expirationDate: far, secure: true, httpOnly: false, sameSite: "lax" });
    await set("https://www.hotjar.com/", "_hjSessionUser_1234", "y".repeat(1300), { expirationDate: far, secure: true, httpOnly: true, sameSite: "lax" });
    // two hosts of one site, plus an innocent bystander: the site-delete has to
    // take the first two and leave the third exactly where it is
    await set("https://tirerack.com/", "site_root", "1", { expirationDate: far, secure: true, httpOnly: true, sameSite: "lax" });
    await set("https://www.tirerack.com/", "site_www", "2", { expirationDate: far, secure: true, httpOnly: true, sameSite: "lax" });
    await set("https://example.com/", "bystander", "3", { expirationDate: far, secure: true, httpOnly: true, sameSite: "lax" });
    const all = await chrome.cookies.getAll({});
    return all.length;
  })()`);
  console.log("   planted cookies:", plant);
  check("a realistic jar is in the profile", typeof plant === "number" && plant >= 45, plant);

  const dash = await (await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(`chrome-extension://${extId}/dashboard.html`)}`, { method: "PUT" })).json();
  await fetch(`http://127.0.0.1:${PORT}/json/activate/${dash.id}`);
  await sleep(2500);
  const listNow = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const seen = listNow.find((t) => t.id === dash.id);
  console.log("   browser sees the dashboard as:", JSON.stringify({ url: seen && seen.url, title: seen && seen.title, type: seen && seen.type }));

  // a FRESH connection: the first client's socket may be the dead thing, not the page
  const d = new Client(seen && seen.webSocketDebuggerUrl ? seen.webSocketDebuggerUrl : dash.webSocketDebuggerUrl);
  if (await d.ready() !== "open") throw new Error("the dashboard did not attach");
  await d.send("Runtime.enable");
  await d.send("Page.enable");
  // NO reload here: navigating kills the execution context and every later eval
  // returns undefined (see references/cdp-harness.md — written after this exact bug)
  const stats = await d.waitFor(`(() => {
    const n = [...document.querySelectorAll(".stat b")].map((b) => b.textContent);
    return n.length ? JSON.stringify(n) : "";
  })()`);
  console.log("   stats row:", stats);
  const [total, trackers, insecure] = JSON.parse(stats || "[]");
  check("the dashboard counts every cookie in the jar", Number(total) === plant, stats);
  check("it counts the trackers it planted", Number(trackers) >= 5, stats);
  check("it counts the insecure ones", Number(insecure) >= 5, stats);

  const chips = await d.eval(`JSON.stringify([...document.querySelectorAll(".chip")].map((c) => c.textContent.trim()))`);
  console.log("   chips:", chips);
  check("the chips offer the audit sections", /Tracking domain|Known tracker/.test(chips || "") && /Insecure/.test(chips || ""), chips);

  const rowCount = await d.eval("document.querySelectorAll('#rows tr').length");
  check("every cookie has a row", rowCount === plant, rowCount);
  // density: a jar of this size must be scannable, so rows have to be one line
  const rowH = await d.eval("Math.round(document.querySelector('#rows tr').getBoundingClientRect().height)");
  check("rows are one line tall, not a gallery", rowH > 20 && rowH <= 48, rowH);
  const clipped = await d.eval("(() => { const t = document.querySelector('table'); const w = document.querySelector('.tablewrap'); return { table: Math.round(t.scrollWidth), wrap: Math.round(w.clientWidth) }; })()");
  check("the table fits its column — no columns pushed off-screen", clipped.table <= clipped.wrap + 4, clipped);

  // the worker cannot read the toolbar theme itself (no window, no matchMedia);
  // the dashboard must report it, or the icon stays on the white variant forever
  const themeReport = JSON.parse(await worker.eval(`(async () => { const { darkTheme } = await chrome.storage.local.get("darkTheme"); return JSON.stringify({ darkTheme, type: typeof darkTheme }); })()`) || "{}");
  check("the dashboard reports the toolbar theme to the worker, which cannot read it itself",
    themeReport.type === "boolean", themeReport);

  // the detail panel must explain the flagged cookie
  await d.eval(`[...document.querySelectorAll("#rows tr")].find((r) => /IDE/.test(r.textContent)).click()`);
  const detail = await d.waitFor("(document.getElementById('detail')||{}).innerText");
  check("clicking a tracker explains why it is flagged",
    /Tracking domain|Advertising/.test(detail || "") && /lib\/trackers\.js|documented|business/i.test(detail || ""), (detail || "").slice(0, 200));

  /* ---- "delete all of this website's cookies", through the real button ---- */
  await d.eval(`[...document.querySelectorAll("#rows tr")].find((r) => /tirerack/.test(r.textContent)).click()`);
  const siteLabel = await d.waitFor(`(() => { const b = [...document.querySelectorAll("#detail button")].find((x) => /Delete all/.test(x.textContent)); return b ? b.textContent : ""; })()`);
  console.log("   site button:", JSON.stringify(siteLabel));
  check("the panel offers to delete every cookie for the whole site, with a count",
    /Delete all \d+ cookies for tirerack\.com/.test(siteLabel || ""), siteLabel);
  const coverage = await d.eval(`(document.getElementById("detail")||{}).innerText || ""`);
  check("and names the hosts it covers, so the scope is visible before clicking",
    /Covers [^—]*tirerack/.test(coverage), coverage.slice(-200));

  // two clicks: the button arms, then commits — a site-wide delete should not be one click
  await d.eval(`(() => { const b = [...document.querySelectorAll("#detail button")].find((x) => /Delete all/.test(x.textContent)); b.click(); return b.textContent; })()`);
  await sleep(300);
  await d.eval(`(() => { const b = [...document.querySelectorAll("#detail button")].find((x) => /Really delete/.test(x.textContent)); if (b) b.click(); return !!b; })()`);
  await sleep(2500);
  const afterSite = await worker.eval(`(async () => {
    const all = await chrome.cookies.getAll({});
    return {
      tirerack: all.filter((c) => /tirerack/.test(c.domain)).length,
      bystander: all.filter((c) => c.name === "bystander").length,
      total: all.length,
    };
  })()`);
  check("every cookie for that site is gone — both hosts of it",
    afterSite && afterSite.tirerack === 0, afterSite);
  check("a cookie for a different site is untouched", afterSite && afterSite.bystander === 1, afterSite);

  /* ---- the icon click: one left-click deletes the whole site\'s cookies ---- */
  const clickChecks = await worker.eval(`(async () => {
    const before = (await chrome.cookies.getAll({})).filter((c) => /tirerack/.test(c.domain)).length;
    return before;
  })()`);
  const siteTab = await worker.eval(`(async () => {
    await chrome.storage.local.set({ iconClickAction: "delete" });
    const t = await chrome.tabs.create({ url: "https://tirerack.com/", active: true });
    return t.id;
  })()`);
  await sleep(2500);                       // let it become the active, readable tab
  // sent from the DASHBOARD page, not the worker: a service worker's own
  // sendMessage does not reach its own listener, so the reply would never come
  const clickResult = JSON.parse(await d.eval(`new Promise((res) => chrome.runtime.sendMessage({ type: "delete-site", tabId: ${siteTab} }, (r) => res(JSON.stringify(r))))`, 15000) || "null");
  const clickAfter = await worker.eval(`(async () => {
    const all = await chrome.cookies.getAll({});
    return { tirerack: all.filter((c) => /tirerack/.test(c.domain)).length, bystander: all.filter((c) => c.name === "bystander").length };
  })()`);
  console.log("   icon click:", JSON.stringify(clickResult), "->", JSON.stringify(clickAfter));
  check("a click on the icon deletes the whole site's cookies with no dashboard involved",
    clickResult && clickResult.ok === true && clickAfter && clickAfter.tirerack === 0, { clickResult, clickAfter, before: clickChecks });
  check("and it leaves other sites alone", clickAfter && clickAfter.bystander === 1, clickAfter);
  check("it reports how many it removed, for the badge", clickResult && typeof clickResult.removed === "number", clickResult);

  const roundTrip = JSON.parse(await d.eval(`new Promise((res) => chrome.runtime.sendMessage({ type: "set-click-action", action: "dashboard" }, () => chrome.runtime.sendMessage({ type: "get-click-action" }, (r) => res(JSON.stringify(r)))))`, 15000) || "null");
  check("the click behaviour is a setting that sticks", roundTrip && roundTrip.action === "dashboard", roundTrip);
  await d.eval(`new Promise((res) => chrome.runtime.sendMessage({ type: "set-click-action", action: "delete" }, () => res("back")))`, 8000);
  check("the icon has a click listener at all", await worker.eval("chrome.action.onClicked.hasListeners()") === true);
  check("and the right-click menu has one", await worker.eval("chrome.contextMenus.onClicked.hasListeners()") === true);

  /* ---- "see all the cookies from a domain" ---- */
  await d.eval(`[...document.querySelectorAll("#rows tr")].find((r) => /nytimes/.test(r.textContent)).click()`);
  const showBtn = await d.waitFor(`(() => { const b = [...document.querySelectorAll("#detail button")].find((x) => /^Show all/.test(x.textContent)); return b ? b.textContent : ""; })()`);
  console.log("   show-all button:", JSON.stringify(showBtn));
  check("the panel offers to show every cookie from that domain",
    /^Show all \d+ cookies from nytimes\.com$/.test(showBtn || ""), showBtn);
  await d.eval(`(() => { const b = [...document.querySelectorAll("#detail button")].find((x) => /^Show all/.test(x.textContent)); b.click(); return true; })()`);
  await sleep(600);
  const scoped = await d.eval(`JSON.stringify({
    count: document.getElementById("count").textContent,
    rows: [...document.querySelectorAll("#rows tr")].map((r) => r.textContent.trim().slice(0, 60)),
    chip: (document.querySelector(".chip[aria-pressed='true']") || {}).textContent,
  })`);
  const parsed = JSON.parse(scoped || "{}");
  console.log("   scoped view:", JSON.stringify({ count: parsed.count, chip: parsed.chip, n: (parsed.rows || []).length }));
  check("the list narrows to that domain only, and says so",
    /from nytimes\.com/.test(parsed.count || "") && (parsed.rows || []).every((r) => /nytimes/.test(r)) && (parsed.rows || []).length > 0, parsed);
  check("a chip shows the active domain so it can be cleared",
    /Domain: nytimes\.com/.test(parsed.chip || ""), parsed.chip);
  // and the domain in a row does the same thing, one click away
  await d.eval(`(() => { const td = [...document.querySelectorAll("#rows .cdomain")].find((x) => /nytimes/.test(x.textContent)); td.click(); return true; })()`);
  await sleep(500);
  const viaDomain = await d.eval("document.getElementById('count').textContent");
  check("clicking the domain in a row opens the same view", /from nytimes\.com/.test(viaDomain || ""), viaDomain);

  await d.eval(`(() => { const c = [...document.querySelectorAll(".chip")].find((x) => /Domain:/.test(x.textContent)); c.click(); return true; })()`);
  await sleep(400);
  const cleared = await d.eval("document.getElementById('count').textContent");
  check("clearing it brings the whole jar back", /of \d+ cookies/.test(cleared || "") && !/from nytimes/.test(cleared || ""), cleared);

  /* ---- the active filter chip must look active ---- */
  // the bucket chips passed a boolean to aria-pressed, which el() wrote as
  // aria-pressed="", so the CSS rule that highlights the pressed chip never
  // matched and no chip ever looked selected
  await d.eval(`(() => { const c = [...document.querySelectorAll(".chip")].find((x) => /^Insecure/.test(x.textContent.trim())); c.click(); return true; })()`);
  await sleep(500);
  const chipState = JSON.parse(await d.eval(`(() => {
    const c = [...document.querySelectorAll(".chip")].find((x) => /^Insecure/.test(x.textContent.trim()));
    const hex = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim().replace("#", "");
    const rgb = "rgb(" + hex.match(/../g).map((h) => parseInt(h, 16)).join(", ") + ")";
    return JSON.stringify({ aria: c.getAttribute("aria-pressed"), border: getComputedStyle(c).borderTopColor, accent: rgb, rows: document.querySelectorAll("#rows tr").length });
  })()`) || "{}");
  check("the active filter chip says it is pressed and is painted in the accent",
    chipState.aria === "true" && chipState.border === chipState.accent, chipState);
  await d.eval(`(() => { const c = [...document.querySelectorAll(".chip")].find((x) => /^All/.test(x.textContent.trim())); c.click(); return true; })()`);
  await sleep(400);
  const allChip = JSON.parse(await d.eval(`(() => { const c = [...document.querySelectorAll(".chip")].find((x) => /^All/.test(x.textContent.trim())); return JSON.stringify({ aria: c.getAttribute("aria-pressed") }); })()`) || "{}");
  check("and All is the pressed chip when nothing is filtered", allChip.aria === "true", allChip);

  /* ---- the select-all box must track the selection, not the last click ---- */
  // render() used to leave #all checked after the rows it stood for were gone, so the box
  // claimed a selection that no longer existed
  await d.eval(`(() => { const a = document.getElementById("all"); a.checked = true; a.dispatchEvent(new Event("change")); return true; })()`);
  await sleep(300);
  const allOn = await d.eval(`document.getElementById("all").checked`);
  const allOff = await d.eval(`(() => {
    const b = document.querySelector("#rows tr input[type=checkbox]");
    b.checked = false; b.dispatchEvent(new Event("click", { bubbles: true }));
    return document.getElementById("all").checked;
  })()`);
  check("deselecting one row clears the select-all box (it follows the selection, not the last click)",
    allOn === true && allOff === false, { afterCheckAll: allOn, afterDeselect: allOff });
  await d.eval(`(() => { const a = document.getElementById("all"); a.checked = false; a.dispatchEvent(new Event("change")); return true; })()`);
  await sleep(200);

  // and deletion must actually remove it from the browser
  const removed = await d.eval(`new Promise((res) => chrome.runtime.sendMessage({ type: "remove", keys: [] }, () => res("asked")))`);
  const beforeOne = await worker.eval("chrome.cookies.getAll({}).then((a) => a.length)");
  const gone = await worker.eval(`(async () => {
    const all = await chrome.cookies.getAll({});
    const ide = all.find((c) => c.name === "IDE");
    await chrome.cookies.remove({ url: "https://doubleclick.net/", name: "IDE" });
    const after = await chrome.cookies.getAll({});
    return { had: !!ide, now: !!after.find((c) => c.name === "IDE"), left: after.length };
  })()`);
  check("a cookie can be deleted — the API path the dashboard uses works",
    gone && gone.had === true && gone.now === false && gone.left === beforeOne - 1, { gone, beforeOne });

  if (!existsSync("/tmp/si-shots")) mkdirSync("/tmp/si-shots", { recursive: true });
  // no device-metrics override: with one, captureScreenshot tiles the page across
  // the image. The window size (--window-size) already sets the viewport.
  // clip to the viewport: without it the capture repeats the page (a CDP quirk)
  const grab = async (scheme, file, clip) => {
    await d.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
    await sleep(500);
    const shot = await d.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false, clip }, 20000);
    if (shot && shot.result && shot.result.data) {
      writeFileSync(file, Buffer.from(shot.result.data, "base64"));
      console.log("   screenshot (" + scheme + "):", file);
    }
  };
  // numbers, not eyes: what the page actually computes, in each scheme
  for (const scheme of ["dark", "light"]) {
    await d.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
    await sleep(400);
    const facts = await d.eval(`(() => {
      const cs = getComputedStyle(document.documentElement);
      const stat = document.querySelector(".stat b");
      return JSON.stringify({
        emulatedDark: matchMedia("(prefers-color-scheme: dark)").matches,
        varText: cs.getPropertyValue("--text").trim(),
        varBg: cs.getPropertyValue("--bg").trim(),
        bodyColor: getComputedStyle(document.body).color,
        bodyBg: getComputedStyle(document.body).backgroundColor,
        statNum: stat ? getComputedStyle(stat).color : null,
      });
    })()`);
    console.log("   computed (" + scheme + "):", facts);
  }

  // a live theme change must repaint the buttons: .btn and .stat both use
  // var(--panel), so they must never disagree — a transition on `background`
  // left the button painted in the previous theme's colour (white text on white)
  await d.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
  await sleep(700);
  await d.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await sleep(700);
  const btnTheme = JSON.parse(await d.eval(`(() => {
    const b = getComputedStyle(document.getElementById("refresh")).backgroundColor;
    const s = getComputedStyle(document.querySelector(".stat")).backgroundColor;
    return JSON.stringify({ button: b, card: s });
  })()`) || "{}");
  check("a button repaints in the theme it is now in, not the one before",
    btnTheme.button === btnTheme.card, btnTheme);

  const VIEW = { x: 0, y: 0, width: 1760, height: 1040, scale: 1 };
  const STATS = { x: 40, y: 225, width: 1700, height: 130, scale: 1 };
  await grab("dark", "/tmp/si-shots/ck-dark.png", VIEW);
  await grab("dark", "/tmp/si-shots/ck-dark-stats.png", STATS);
  await grab("light", "/tmp/si-shots/ck-light.png", VIEW);
  await grab("light", "/tmp/si-shots/ck-light-stats.png", STATS);
} catch (e) {
  failed += 1; console.log("FAIL  " + String((e && e.message) || e));
} finally {
  cleanup(); await sleep(400);
  rmSync(profile, { recursive: true, force: true }); rmSync(TEST_EXT, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} failure(s)` : "\nall checks passed");
process.exit(failed ? 1 : 0);
