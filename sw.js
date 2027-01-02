const CACHE='analytix-p2p-control-v35-orden';
const ASSETS=['./','./index.html','./merge.js','./manifest.webmanifest','./icons/icon-192.png','./icons/icon-512.png','./bg.webp','./bg-m.webp','./gate.webp','./ban.webp','./feats.webp','./coins.webp','./coin.mp3'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>Promise.allSettled(ASSETS.map(a=>c.add(a)))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==CACHE).map(x=>caches.delete(x)))).then(()=>self.clients.claim())));
// Primero internet (así llega la versión nueva); si tarda o falla, la copia guardada.
const RETRY='<meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="8"><body style="background:#0b0e11;color:#eaecef;font:16px system-ui;text-align:center;padding:60px 20px">Sin conexión con el servidor. Reintentando…';
self.addEventListener('fetch',e=>{const r=e.request,u=new URL(r.url);
  if(r.method!=='GET'||u.origin!==location.origin||u.pathname.endsWith('/healthz')||u.pathname.includes('/api/'))return;
  const page=r.mode==='navigate'&&/\/(index\.html)?$/.test(u.pathname),key=page?'./index.html':r;
  const net=fetch(r).then(async res=>{
    try{
      const html=(res.headers.get('content-type')||'').includes('text/html');
      // No guardar la página de espera de Render: solo HTML que sea la propia app.
      if(res.ok&&(!html||(await res.clone().text()).includes('<title>ANALYTIX P2P CONTROL</title>')))await(await caches.open(CACHE)).put(key,res.clone());
    }catch{} // si falla el guardado, la página carga igual
    return res});
  e.waitUntil(net.catch(()=>{}));
  const saved=()=>caches.match(key,{ignoreSearch:true});
  e.respondWith((async()=>{
    if(!page)return await saved()||net;
    const fast=await Promise.race([net.then(x=>x.ok?x:null,()=>null),new Promise(ok=>setTimeout(ok,3500,null))]);
    return fast||await saved()||net.catch(()=>new Response(RETRY,{headers:{'content-type':'text/html; charset=utf-8'}}));
  })());
});

self.addEventListener('push',e=>{const m=e.data?e.data.json():{title:'Analytix P2P',body:'Revisa el precio.'};
  e.waitUntil(Promise.all([self.registration.showNotification(m.title,{body:m.body,icon:'icons/icon-192.png',badge:'icons/icon-192.png',vibrate:[200,80,200,80,300]}),
    self.clients.matchAll({type:'window'}).then(l=>l.forEach(c=>c.postMessage({coins:true,title:m.title,body:m.body})))]))});
self.addEventListener('notificationclick',e=>{e.notification.close();e.waitUntil(self.clients.matchAll({type:'window'}).then(l=>l[0]?l[0].focus():self.clients.openWindow('./')))});
