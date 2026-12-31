const CACHE='analytix-p2p-control-v24';
const ASSETS=['./','./index.html','./manifest.webmanifest','./icons/icon-192.png','./icons/icon-512.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>Promise.allSettled(ASSETS.map(a=>c.add(a)))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==CACHE).map(x=>caches.delete(x)))).then(()=>self.clients.claim())));
// Abre al instante desde el teléfono y actualiza en segundo plano (Render Free se duerme).
self.addEventListener('fetch',e=>{const r=e.request,u=new URL(r.url);
  if(r.method!=='GET'||u.origin!==location.origin||u.pathname.endsWith('/healthz')||u.pathname.includes('/api/'))return;
  const key=r.mode==='navigate'&&/\/(index\.html)?$/.test(u.pathname)?'./index.html':r;
  const net=fetch(r).then(async res=>{
    const html=(res.headers.get('content-type')||'').includes('text/html');
    // No guardar la página de espera de Render: solo HTML que sea la propia app.
    if(res.ok&&(!html||(await res.clone().text()).includes('<title>ANALYTIX P2P CONTROL</title>'))){const copy=res.clone();caches.open(CACHE).then(c=>c.put(key,copy)).catch(()=>{})}
    return res});
  e.waitUntil(net.catch(()=>{}));
  // Si la copia o la red fallan, nunca mostrar ERR_FAILED: intentar la red y, si no, avisar.
  e.respondWith(caches.match(key,{ignoreSearch:true}).catch(()=>null).then(c=>c||net).catch(()=>r.mode==='navigate'
    ?new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sin conexión</title><body style="background:#0b0e11;color:#eaecef;font:16px system-ui;text-align:center;padding:48px 20px"><h2>No pude conectar con el servidor</h2><p>Puede estar despertando. Reintentando en 15 segundos…</p><p><a style="color:#f0b90b" href="./">Reintentar ahora</a></p><script>setTimeout(()=>location.reload(),15000)</script>',{status:503,headers:{'Content-Type':'text/html; charset=utf-8'}})
    :Response.error()));
});

self.addEventListener('push',e=>{const m=e.data?e.data.json():{title:'Analytix P2P',body:'Revisa el precio.'};
  e.waitUntil(Promise.all([self.registration.showNotification(m.title,{body:m.body,icon:'icons/icon-192.png',badge:'icons/icon-192.png',vibrate:[200,80,200,80,300]}),
    self.clients.matchAll({type:'window'}).then(l=>l.forEach(c=>c.postMessage({coins:true})))]))});
self.addEventListener('notificationclick',e=>{e.notification.close();e.waitUntil(self.clients.matchAll({type:'window'}).then(l=>l[0]?l[0].focus():self.clients.openWindow('./')))});
