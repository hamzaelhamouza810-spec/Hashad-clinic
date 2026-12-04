/* Hashad Clinic — service worker: emergency push notifications only.
   No caching (the app always fetches fresh data from the server). */
self.addEventListener('push', (event) => {
  let data = { title: 'Hashad Clinic', body: 'رسالة جديدة' };
  try { if (event.data) data = event.data.json(); } catch { /* keep defaults */ }
  event.waitUntil(
    self.registration.showNotification(data.title || 'Hashad Clinic', {
      body: data.body || 'رسالة جديدة',
      tag: data.tag || 'hashad',
      renotify: true,
      icon: '/favicon.svg',
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) { if ('focus' in c) return c.focus(); }
      return self.clients.openWindow('/');
    })
  );
});
