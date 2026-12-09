// Service worker: lets the agent app be installed and wakes a locked phone when a caller is waiting.
// It does not cache calls or data.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});

// A push arrives with no text. We show one fixed notice, unless the app is already open and visible.
self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (wins.some((w) => w.visibilityState === 'visible')) return; // the app is open and already rings
    await self.registration.showNotification('Incoming call', {
      body: 'A customer is waiting. Tap to open freecall and answer.',
      tag: 'fc-call', renotify: true, requireInteraction: true, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', vibrate: [300, 150, 300, 150, 300],
    });
  })());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const app = wins.find((w) => new URL(w.url).pathname.startsWith('/app'));
    if (app) return app.focus();
    return self.clients.openWindow('/app');
  })());
});
