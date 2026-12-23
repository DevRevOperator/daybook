// Only handle launches of the planner. No caching of planner data, sign-in
// redirects, session tokens, or other repositories on this Pages origin.
const root = new URL(self.registration.scope);
self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;
  const url = new URL(request.url);
  if (url.origin !== root.origin || url.pathname !== root.pathname || url.search) return;
  event.respondWith(fetch(request).catch(() => new Response(`<!doctype html>
    <html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Daybook · Offline</title>
    <style>
      html { color-scheme: light dark; font: 16px/1.5 system-ui; }
      body { max-width: 340px; margin: 25vh auto 0; padding: 24px; }
      strong { color: light-dark(#3158c9,#a2bcff); letter-spacing: 1px; }
      h1 { font-size: 28px; }
      a { display: inline-block; background: #3158c9; color: white; text-decoration: none; padding: 12px 20px; border-radius: 12px; }
    </style>
    <strong>DAYBOOK</strong><h1>You're offline</h1>
    <p>Connect to the internet to open your tasks and habits.</p><a href="./">Try again</a></html>`,
    { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
  )));
});
