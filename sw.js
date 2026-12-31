const CACHE='analytix-p2p-control-v23';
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
    if(res.ok&&(!html||(await res.clone().text()).includes('<title>ANALYTIX P2P CONTROL</title>')))await(await caches.open(CACHE)).put(key,res.clone());
    return res});
  e.waitUntil(net.catch(()=>{}));
  e.respondWith(caches.match(key,{ignoreSearch:true}).then(c=>c||net));
});

self.addEventListener('push',e=>{const m=e.data?e.data.json():{title:'Analytix P2P',body:'Revisa el precio.'};
  e.waitUntil(Promise.all([self.registration.showNotification(m.title,{body:m.body,icon:'icons/icon-192.png',badge:'icons/icon-192.png',vibrate:[200,80,200,80,300]}),
    self.clients.matchAll({type:'window'}).then(l=>l.forEach(c=>c.postMessage({coins:true})))]))});
self.addEventListener('notificationclick',e=>{e.notification.close();e.waitUntil(self.clients.matchAll({type:'window'}).then(l=>l[0]?l[0].focus():self.clients.openWindow('./')))});
