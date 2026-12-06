/* Research Studio Service Worker — Native PWA Web Push (iOS 16.4+ & Desktop) */

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let payload = {
    title: "Research Studio",
    body: "你有一条新提醒，点击查看详情。",
    url: "/",
    tag: "research-studio",
  };
  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === "object") {
        payload = { ...payload, ...parsed };
      }
    } catch {
      const text = event.data.text();
      if (text) payload.body = text;
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: payload.tag || "research-studio",
      renotify: true,
      data: { url: payload.url || "/" },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || "/";

  event.waitUntil(
    (async () => {
      const urlObj = new URL(targetUrl, self.location.origin);
      const threadId = urlObj.searchParams.get("thread");
      const allClients = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });

      for (const client of allClients) {
        if ("focus" in client) {
          await client.focus();
          if (threadId) {
            client.postMessage({ type: "OPEN_THREAD", threadId });
          }
          return;
        }
      }

      if (self.clients.openWindow) {
        await self.clients.openWindow(urlObj.href);
      }
    })()
  );
});
