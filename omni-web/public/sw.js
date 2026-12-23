/* Fonex Omni Service Worker — Web Push notification handler (Phase 3) */

self.addEventListener('push', (event) => {
  let payload = { title: 'Fonex Omni', body: 'New conversation activity', tag: 'fonex-omni', url: '/app/service-desk/inbox' };
  try {
    if (event.data) {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    }
  } catch {
    if (event.data) {
      payload.body = event.data.text();
    }
  }

  let targetUrl = '/app/service-desk/inbox';
  const matchFromUrl = typeof payload.url === 'string' && payload.url.match(/conversations\/(\d+)/);
  const matchFromTag = typeof payload.tag === 'string' && payload.tag.match(/_(\d+)_\d+$/);
  const displayId = (matchFromUrl && matchFromUrl[1]) || (matchFromTag && matchFromTag[1]);
  if (displayId) {
    targetUrl = `/app/service-desk/inbox?display_id=${encodeURIComponent(displayId)}`;
  }

  event.waitUntil(
    self.registration.showNotification(payload.title || 'Fonex Omni', {
      body: payload.body || '',
      tag: payload.tag || 'fonex-omni',
      data: { url: targetUrl },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/app/service-desk/inbox';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.includes('/app/') && 'focus' in client) {
          client.navigate(targetUrl);
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
