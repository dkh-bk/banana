// Service worker: makes the app installable (no caching — the app is live-only) and shows push
// notifications when a session finishes a turn while no app window is visible.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {}); // network passthrough

self.addEventListener("push", (e) => {
  e.waitUntil((async () => {
    let d = {};
    try { d = e.data?.json() ?? {}; } catch {}
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (wins.some((w) => w.visibilityState === "visible")) return; // app is open and on screen
    await self.registration.showNotification(d.title || "Banana", {
      body: d.body || "", tag: d.sid || "turn", icon: "/icons/icon-192.png?v=4", badge: "/icons/icon-192.png?v=4", data: { sid: d.sid },
    });
  })());
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = e.notification.data?.sid ? `/?session=${encodeURIComponent(e.notification.data.sid)}` : "/";
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const w = wins[0];
    if (w) { await w.focus(); return w.navigate(url).catch(() => {}); }
    return self.clients.openWindow(url);
  })());
});
