const C = 'memento-v4';
const CORE = ['./', 'index.html', 'parser.js', 'logic.js', 'pdf.js', 'manifest.webmanifest', 'icon.svg',
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs',
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs'];
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => Promise.allSettled(CORE.map(u => c.add(u)))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method === 'POST' && u.pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      try {
        const f = (await e.request.formData()).get('report');
        if (f && f.size) {
          const c = await caches.open('memento-share');
          await c.put('shared-report', new Response(f, { headers: { 'Content-Type': f.type || 'application/pdf', 'X-Name': encodeURIComponent(f.name || 'raport.pdf') } }));
        }
      } catch {}
      return Response.redirect(new URL('./?shared=1', self.registration.scope).href, 303);
    })());
    return;
  }
  if (e.request.method !== 'GET' || e.request.url.includes('api.telegram.org')) return;
  e.respondWith(fetch(e.request).then(r => { const cp = r.clone(); if (r.ok) caches.open(C).then(c => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request)));
});
