<p align="center"><img src="icons/white-128.png" width="96" alt="Cookie Keeper icon"></p>

<h1 align="center">Cookie Keeper</h1>

<p align="center"><strong>See every cookie you have, understand which ones are working against you, and delete them — locally.</strong></p>

<p align="center">
<img alt="Manifest V3" src="https://img.shields.io/badge/Manifest-V3-4285F4?logo=googlechrome&logoColor=white">
<img alt="Chromium" src="https://img.shields.io/badge/Chromium-Chrome%20%C2%B7%20Edge%20%C2%B7%20Brave%20%C2%B7%20Vivaldi-blue">
<img alt="License" src="https://img.shields.io/badge/license-PolyForm%20Noncommercial-blue">
</p>

## License

[PolyForm Noncommercial 1.0.0](LICENSE) — free to read, learn from, and use for **noncommercial** purposes. **Commercial use is not permitted** without a separate license from the author.

## What it does

- **Full cookie dashboard** — every cookie, grouped and explained, not a raw list
- **Tracker awareness** — `lib/trackers.js` classifies known tracking domains so you can see which cookies are following you around
- **Delete locally** — clear what you do not want, straight from the dashboard
- **Site icons** — each site shows its own favicon so the dashboard reads at a glance
- **Right-click actions** — reach the useful actions from the context menu

## Permissions — and why

| Permission | Why it's needed |
|---|---|
| `favicon` | Show each site's own icon in the dashboard |
| `contextMenus` | The right-click actions |
| `storage` | Remember your settings |

## Layout

```
cookie-keeper/
├── manifest.json       MV3, minimal permissions
├── background.js       service worker
├── dashboard.html/.css/.js  the full-page dashboard
├── lib/
│   ├── audit.js         cookie audit logic
│   ├── browser-api.js   cross-browser API shim
│   └── trackers.js      known tracker classification
├── tests/              unit suites (audit · browser-api)
└── tools/              load-test.mjs · make-icons.sh
```

## Install

No build step — it's plain files:

1. Open `chrome://extensions` (or `vivaldi://extensions`, `edge://extensions`)
2. Enable **Developer mode** (top right)
3. **Load unpacked** → select this folder

Works in Chrome, Edge, Brave and Vivaldi. After editing code, press the ↻ reload icon on the extensions page.

## Tests

From a fresh clone, with Node.js and a Chromium-family browser installed — no setup, the dependencies bootstrap themselves:

```sh
node tools/load-test.mjs vivaldi   # end-to-end: loads the extension into a real browser
node tests/test_audit.mjs          # unit tests for lib/audit.js
node tests/test_browser_api.mjs    # unit tests for lib/browser-api.js (uses jsdom)
```

The load test plants a known jar of 48 cookies, opens the dashboard and checks what it reports and what it deletes. Pass the browser binary as the first argument (`vivaldi`, `google-chrome`, `chromium`, …); it defaults to `vivaldi` and runs headless, writing screenshots to `/tmp/si-shots`.

`ws` and `jsdom` are declared in `package.json`; if `node_modules` is missing, the suites install them on demand (`npm install --no-save`), so a bare clone runs as-is. `node_modules` is never committed.

## Privacy

Everything runs locally in your browser. No telemetry, no accounts, no servers — your cookies never leave your machine.
