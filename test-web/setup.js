// Shared environment setup for component tests (loaded by every test-web file via vitest.config.mjs).
// jsdom is missing browser APIs Quasar touches while mounting and positioning popups; each stub below
// names the Quasar use it stands in for. Nothing here is exercised by application code.

// matchMedia: Quasar's Dark plugin in "auto" mode builds a MediaQueryList for
// (prefers-color-scheme: dark) and re-reads `matches` when change events fire. jsdom's own
// matchMedia never reports dark and cannot deliver events, so "follow the system preference"
// would be untestable with it. This fake reads window.__systemDark on every access; the exposed
// __setSystemDark() flips it and fires registered listeners like a browser would.
const mediaListeners = [];
window.matchMedia = (query) => ({
  media: query,
  get matches() {
    return query.includes("prefers-color-scheme") ? window.__systemDark === true : false;
  },
  addEventListener(type, cb) {
    if (type === "change") mediaListeners.push({ query, cb });
  },
  removeEventListener(type, cb) {
    const index = mediaListeners.findIndex((entry) => entry.query === query && entry.cb === cb);
    if (index !== -1) mediaListeners.splice(index, 1);
  },
  // Legacy listener API: Quasar's Dark plugin still uses addListener/removeListener.
  addListener(cb) {
    this.addEventListener("change", cb);
  },
  removeListener(cb) {
    this.removeEventListener("change", cb);
  },
});

/** Sets the fake system preference and fires change listeners, like an OS theme switch. */
window.__setSystemDark = (dark) => {
  window.__systemDark = dark;
  for (const { query, cb } of mediaListeners) {
    if (query.includes("prefers-color-scheme")) cb({ matches: dark, media: query });
  }
};

// ResizeObserver: Quasar's dist references it (5 sites) for responsive and popup sizing. jsdom has
// no layout engine and no observer; the stub records nothing and never fires, which is enough for
// components that only construct one on mount.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
window.ResizeObserver = ResizeObserverStub;

// IntersectionObserver: referenced twice in Quasar's dist (scroll-driven components). None of the
// components under test use it today, but the stub keeps any future component mount safe.
class IntersectionObserverStub {
  constructor(cb) {
    this.cb = cb;
  }
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}
window.IntersectionObserver = IntersectionObserverStub;

// Element.prototype.scrollIntoView and window/element scrollTo: jsdom implements neither, and
// Quasar's popup positioning calls scrollTo on the scroll parent when placing a menu. No-op stubs
// keep those calls from throwing; scroll position is not something these tests assert.
Element.prototype.scrollIntoView = function scrollIntoView() {};
window.scrollTo = function scrollTo() {};
Element.prototype.scrollTo = function scrollTo() {};
