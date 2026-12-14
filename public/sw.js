/* The service worker of «Гроші»: PUSH ONLY. No fetch handler and no cache —
   pages always come from the network, exactly as without it. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) {}
  event.waitUntil(
    self.registration.showNotification(data.title || "Гроші", {
      body: data.body || "",
      tag: data.tag,
      icon: "/money/icon-192.png",
      badge: "/money/icon-192.png",
      data: { url: data.url || "/cabinet/groshi" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/cabinet/groshi", self.location.origin);
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if (new URL(client.url).pathname === url.pathname && "focus" in client) return client.focus();
      }
      return self.clients.openWindow(url.href);
    }),
  );
});
