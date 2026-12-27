/**
 * Shows the notifications that the Porta server sends. The build pulls this
 * file into the service worker that it generates. `pnpm dev` generates none, so
 * there the page registers this file itself.
 */

self.skipWaiting();

self.addEventListener("push", (event) => {
  const {
    title = "Porta",
    body = "Open Porta to see what is new.",
    navigate = self.registration.scope,
  } = read(event.data);
  // iOS takes the permission away from an app that shows nothing.
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      // What is new about a chat takes the place of what is outdated by then.
      tag: navigate,
      // Without this, it would come without a sound.
      renotify: true,
      icon: "icons/icon-192.png",
      data: { url: navigate },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(open(event.notification.data.url));
});

/** The format is Declarative Web Push. Newer Safaris read it by themselves. */
function read(message) {
  try {
    return message.json().notification ?? {};
  } catch {
    return {};
  }
}

/**
 * A page that is open goes there by itself, and is not loaded anew. Newer
 * iPhones do not ask this worker: they load the address in the open app.
 */
async function open(url) {
  const pages = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  const porta = pages.find((page) =>
    page.url.startsWith(self.registration.scope),
  );
  if (!porta) return self.clients.openWindow(url);
  porta.postMessage({ type: "open", url });
  return porta.focus();
}
