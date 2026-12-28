// cuma buat ngasih tahu kalau server di Termux belum nyala
const mati = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<body style="margin:0;height:100vh;display:grid;place-content:center;text-align:center;background:#0e1110;color:#e8eae8;font-family:system-ui;padding:24px">
<h2>Server belum nyala</h2><p style="color:#9aa19d">Buka Termux, lalu kembali ke sini.</p>
<button onclick="location.reload()" style="padding:12px 24px;border:0;border-radius:99px;background:#f4a28c">Coba lagi</button>`;
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => new Response(mati, { headers: { 'content-type': 'text/html; charset=utf-8' } })));
});
