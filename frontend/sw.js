// Starflow service worker: offline shell + scheduler wake-ups.
// Periodic Background Sync (installed PWA, Chromium) wakes the worker;
// it cannot sign transactions (keys never leave the page), so it
// nudges the user and any open tab runs the due payments. Honest
// boundary, stated in the UI copy too.
const CACHE = "starflow-shell-v14";
const SHELL = ["./", "index.html", "styles.css", "js/app.js",
  "logo.svg", "js/alive.js", "js/config.js", "js/util.js", "js/passkey.js",
  "vendor/stellar-sdk.min.js", "vendor/qrcode.js",
  "fonts/fraunces-latin.woff2", "fonts/fraunces-italic-username.woff2",
  "fonts/plus-jakarta-sans-latin.woff2",
  "fonts/ibm-plex-mono-500-latin.woff2",
  "fonts/ibm-plex-mono-600-latin.woff2",
  "manifest.webmanifest"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin)
    return; // Horizon/RPC/sponsor always hit the network
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
    }
    return res;
  }).catch(async () => (await caches.match(e.request)) ||
    (e.request.mode === "navigate" ? caches.match("index.html") : Response.error())));
});
async function wakeScheduler(source) {
  const clients = await self.clients.matchAll({ type: "window" });
  for (const c of clients) c.postMessage({ type: "scheduler-wake", source });
  if (!clients.length && self.registration.showNotification) {
    await self.registration.showNotification("Starflow", {
      body: "Scheduled payments may be due — open Starflow to run them.",
      tag: "starflow-scheduler",
    }).catch(() => {});
  }
}
self.addEventListener("periodicsync", (e) => {
  if (e.tag === "starflow-scheduler") e.waitUntil(wakeScheduler("periodic"));
});
self.addEventListener("sync", (e) => {
  if (e.tag === "starflow-scheduler") e.waitUntil(wakeScheduler("sync"));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.openWindow("./"));
});
