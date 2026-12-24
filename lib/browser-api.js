/**
 * One API namespace for every engine this ships to — resolved lazily, per access.
 *
 * Firefox exposes `browser` (promises). Chrome/Vivaldi exposes `chrome` with promises
 * in MV3. Firefox's `chrome` is callback-only — which is why nothing in this tree calls
 * `chrome.*` directly: it would work in one browser and return undefined in the other.
 *
 * THE CALLBACK BRIDGE. Every caller in this tree uses Chrome's callback style
 * (`api.runtime.sendMessage(msg, reply)`, `api.permissions.contains(q, cb)`). A Firefox
 * `browser.*` method returns a promise and IGNORES a trailing callback — so in the Zen
 * build those calls would never resolve and the UI would simply hang. The proxy detects
 * a trailing callback on a Firefox method, pops it, and feeds it from the promise.
 * Chrome's own behaviour is passed through untouched.
 *
 * The proxy is recursive, because the calls that need bridging (`runtime.sendMessage`,
 * `permissions.contains`) live on nested objects — and it resolves the engine on EVERY
 * access, so a test harness (or a page) that installs its stub after this module was
 * parsed still gets picked up. In Node neither global exists and the proxy yields
 * undefined for everything, so the pure modules stay unit-testable with no browser.
 */
const engine = () => (typeof browser !== "undefined" && browser && browser.runtime) ? browser
  : (typeof chrome !== "undefined" && chrome) ? chrome
  : {};

/** Firefox's promise-based namespace, as opposed to Chrome's callback-based one. */
const isFirefoxNamespace = (g) => typeof browser !== "undefined" && browser && g === browser;

/** A trailing function argument is a callback only when it is not the method's sole argument. */
const splitCallback = (args) =>
  args.length >= 2 && typeof args[args.length - 1] === "function" ? args.slice(0, -1) : null;

function wrap(g, value, receiver) {
  if (typeof value !== "function") return value;
  if (!isFirefoxNamespace(g)) return value.bind(receiver);
  return (...args) => {
    const bridged = splitCallback(args);
    if (!bridged) return value.apply(receiver, args);
    const cb = args[args.length - 1];
    return value.apply(receiver, bridged).then(
      (result) => { try { cb(result); } catch (e) { /* the callback's own problem */ } return result; },
      (err) => { try { cb(undefined); } catch (e) { /* ditto */ } throw err; });
  };
}

const proxied = (g, target) => new Proxy(target, {
  get(_t, prop) {
    const value = target[prop];
    // bind methods to the object they live on: chrome.runtime.getURL called with the
    // wrong `this` throws "Illegal invocation"
    if (value && typeof value === "object" && typeof value.then !== "function") return proxied(g, value);
    return wrap(g, value, target);
  },
  has(_t, prop) { return prop in target; },
});

const api = new Proxy({}, {
  get(_t, prop) {
    const g = engine();                                   // fresh on every access
    const value = g[prop];
    if (value && typeof value === "object" && typeof value.then !== "function") return proxied(g, value);
    return wrap(g, value, g);
  },
  has(_t, prop) { return prop in engine(); },
});
export { api };
export default api;
