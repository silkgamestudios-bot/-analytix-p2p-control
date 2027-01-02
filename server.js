'use strict';
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const PORT=Number(process.env.PORT||10000);
// v32: los archivos se buscan sueltos en la raíz del repositorio (como los subes a GitHub) y, si no están, en public/.
const PUB=path.join(__dirname,'public'),zlib=require('node:zlib');
const TXT='; charset=utf-8',FILES={'/index.html':'text/html'+TXT,'/sw.js':'text/javascript'+TXT,'/merge.js':'text/javascript'+TXT,'/manifest.webmanifest':'application/manifest+json','/icons/icon-192.png':'image/png','/icons/icon-512.png':'image/png','/bg.webp':'image/webp','/bg-m.webp':'image/webp','/gate.webp':'image/webp','/ban.webp':'image/webp','/feats.webp':'image/webp','/coins.webp':'image/webp','/coin.mp3':'audio/mpeg'};
const where=p=>[path.join(__dirname,p),path.join(__dirname,path.basename(p)),path.join(PUB,p)].find(f=>fs.existsSync(f));
let AXM=null;try{AXM=require(where('/merge.js'))}catch(e){console.error('Falta merge.js: sin él, dos celulares con la misma cuenta pueden pisarse los datos.')}
// Se sirven comprimidos y con ETag: el celular solo baja la app cuando cambia.
const statics=new Map();
function serveFile(req,res,p){
  let s=statics.get(p);
  if(!s){const f=where(p);if(!f)return send(res,404,'text/plain','Not found');const buf=fs.readFileSync(f);
    s={buf,gz:/text|json|javascript/.test(FILES[p])?zlib.gzipSync(buf,{level:9}):null,etag:'"'+crypto.createHash('sha1').update(buf).digest('base64url').slice(0,20)+'"'};statics.set(p,s)}
  const h={'Content-Type':FILES[p],ETag:s.etag,'Cache-Control':/image|audio/.test(FILES[p])?'public, max-age=604800':'no-cache',Vary:'Accept-Encoding','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'strict-origin-when-cross-origin'};
  if(req.headers['if-none-match']===s.etag){res.writeHead(304,h);return res.end()}
  const gz=s.gz&&/\bgzip\b/.test(req.headers['accept-encoding']||'');if(gz)h['Content-Encoding']='gzip';
  res.writeHead(200,h);res.end(req.method==='HEAD'?undefined:gz?s.gz:s.buf);
}
// Precios P2P: consulta que usa la web de Binance (no es una API oficial y puede cambiar).
const P2P=process.env.P2P_URL||'https://p2p.binance.com/bapi/c2c/v2/friendly/c2c/adv/search',cache=new Map();
async function side(asset,fiat,tradeType,bank,type){
  const page=async page=>{const r=await fetch(P2P,{method:'POST',headers:{'Content-Type':'application/json','User-Agent':'Mozilla/5.0','Cache-Control':'no-cache'},body:JSON.stringify({asset,fiat,tradeType,page,rows:20,payTypes:bank?[bank]:[],countries:[],publisherType:type==='m'?'merchant':null,proMerchantAds:false,shieldMerchantAds:false}),signal:AbortSignal.timeout(8000)});
  if(!r.ok)throw Error('Binance respondió '+r.status);return(await r.json()).data||[]};
  // Dos páginas de anuncios: así aparecen más bancos.
  const[p1,p2]=await Promise.all([page(1),page(2).catch(()=>[])]),seen=new Set();
  let v=[...p1,...p2].filter(x=>Number(x?.adv?.price)>0&&(!x.adv.advNo||!seen.has(x.adv.advNo)&&seen.add(x.adv.advNo)));
  if(type==='u')v=v.filter(x=>x.advertiser?.userType!=='merchant');
  // Fuera los anuncios promocionados o no disponibles: falsean el mejor precio.
  const real=v.filter(x=>!x.privilegeType&&x.adv.isTradable!==false);if(real.length)v=real;
  if(!v.length)throw Error('sin anuncios para '+asset+'/'+fiat);
  const dir=tradeType==='BUY'?1:-1,num=x=>Number(x)||0;v.sort((a,b)=>dir*(a.adv.price-b.adv.price));
  const top=v.slice(0,5),s=top.map(x=>num(x.adv.price));
  // Ya van ordenados: el primero de cada banco es su mejor precio.
  const banks={};
  for(const{adv:a,advertiser:u={}}of v)for(const m of a.tradeMethods||[]){const k=m.tradeMethodName||m.identifier;if(!k)continue;
    const b=banks[k]??={p:num(a.price),n:0,id:String(m.identifier||''),who:String(u.nickName||'Anunciante').slice(0,30),u:String(u.userNo||''),min:num(a.minSingleTransAmount)};b.n++}
  return{banks,ads:v.slice(0,40).map(({adv:a,advertiser:u={}})=>({n:String(u.nickName||'Anunciante').slice(0,30),u:String(u.userNo||''),p:num(a.price),min:num(a.minSingleTransAmount),max:num(a.dynamicMaxSingleTransAmount||a.maxSingleTransAmount),qty:num(a.surplusAmount),pay:(a.tradeMethods||[]).map(m=>m.tradeMethodName||m.identifier).filter(Boolean).slice(0,3).join(', '),orders:num(u.monthOrderCount),rate:num(u.monthFinishRate)})),price:s[Math.floor(s.length/2)],best:s[0],vol:Math.round(top.reduce((t,x)=>t+num(x.adv.surplusAmount),0))};
}
// Historial permanente en Upstash (el disco de Render Free se borra). Claves: variables de entorno.
const DB=process.env.UPSTASH_REDIS_REST_URL,TOKEN=process.env.UPSTASH_REDIS_REST_TOKEN,hist=new Map(),MAX=8640,last={},started=Date.now(); // 30 días
let db=DB&&TOKEN?'conectando':'sin configurar';
async function redis(...cmd){
  if(!DB||!TOKEN)return null;
  try{const r=await fetch(DB,{method:'POST',headers:{Authorization:'Bearer '+TOKEN},body:JSON.stringify(cmd),signal:AbortSignal.timeout(8000)});
    if(!r.ok)throw Error(r.status);const out=(await r.json()).result;db='ok';return out}
  catch(e){db='error '+e.message;return null}
}
async function load(){
  for(const k of((await redis('SMEMBERS','pairs'))||[]).slice(0,20)){const h=((await redis('LRANGE','hist:'+k,0,-1))||[]).map(x=>JSON.parse(x));hist.set(k,h);if(h.length)last[k]=h.at(-1)[0]}
}
function record(k,row){
  const h=hist.get(k)||[];hist.set(k,h);
  if(h.length&&row[0]-h.at(-1)[0]<29e4)return;
  last[k]=row[0];h.push(row);if(h.length>MAX)h.shift();
  if(h.length===1)redis('SADD','pairs',k);
  redis('RPUSH','hist:'+k,JSON.stringify(row)).then(()=>redis('LTRIM','hist:'+k,-MAX,-1));
}
function sample(){for(const k of [...new Set(['USDT/DOP',...hist.keys()])].slice(0,5)){const[a,f]=k.split('/');Promise.resolve(quote(a,f)).catch(()=>{})}}
const ready=load().catch(()=>{}).then(sample);
setInterval(sample,300000);
function quote(asset,fiat,bank='',type=''){
  const k=asset+'/'+fiat,ck=k+'|'+bank+'|'+type,c=cache.get(ck);
  if(c&&Date.now()-c.at<15000)return c.data;
  if(cache.size>200)cache.clear();
  // BUY = anuncios donde se compra; SELL = anuncios donde se vende.
  const data=Promise.all([side(asset,fiat,'BUY',bank,type),side(asset,fiat,'SELL',bank,type)]).then(([b,s])=>{if(!bank&&!type)record(k,[Date.now(),s.price,b.price,s.vol,b.vol]);return{ok:true,bank,type,buy:b.price,sell:s.price,bestBuy:b.best,bestSell:s.best,buyAds:b.ads,sellAds:s.ads,buyBanks:b.banks,sellBanks:s.banks,sv:s.vol,bv:b.vol,at:new Date().toISOString()}});
  cache.set(ck,{at:Date.now(),data});data.catch(()=>cache.delete(ck));
  return data;
}
// Freno: nadie puede pedir precios sin límite (Binance bloquearía el servidor).
const hits=new Map();setInterval(()=>hits.clear(),60000);
const flood=req=>{const ip=String(req.headers['x-forwarded-for']||req.socket.remoteAddress).split(',').at(-1).trim(),c=(hits.get(ip)||0)+1;hits.set(ip,c);return c>120};
function send(res,code,type,body){res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'strict-origin-when-cross-origin'});res.end(body)}
// Cuentas: contraseña con scrypt, sesiones de 30 días y datos por usuario en Upstash.
const crypto=require('node:crypto'),{promisify}=require('node:util'),scrypt=promisify(crypto.scrypt),locks=new Map();
async function kv(...cmd){ // falla en voz alta: un error nunca se confunde con "no hay datos"
  if(!DB||!TOKEN)throw Error('sin base de datos');
  const r=await fetch(DB,{method:'POST',headers:{Authorization:'Bearer '+TOKEN},body:JSON.stringify(cmd),signal:AbortSignal.timeout(8000)}),j=await r.json();
  if(!r.ok||j.error)throw Error('Upstash '+r.status);return j.result;
}
function body(req,max=900000){return new Promise((ok,no)=>{let size=0;const c=[];req.on('data',d=>{size+=d.length;if(size>max){no(Error('grande'));req.destroy()}else c.push(d)});req.on('end',()=>{try{ok(JSON.parse(Buffer.concat(c)))}catch(e){no(e)}});req.on('error',no)})}
// Los datos se guardan comprimidos: caben unas 10 veces más operaciones.
const pack=o=>'gz:'+zlib.gzipSync(JSON.stringify(o)).toString('base64'),unpack=x=>!x?null:x.startsWith('gz:')?JSON.parse(zlib.gunzipSync(Buffer.from(x.slice(3),'base64'))):JSON.parse(x);
const newId=()=>String(Date.now()*100+Math.floor(Math.random()*100)),USER=/^[a-z0-9_.-]{3,30}$/;
async function limit(key,max,secs){const c=await kv('INCR',key);if(c===1)await kv('EXPIRE',key,secs);return c>max}
// Google: se verifica aquí la firma del token, a quién va dirigido y su vencimiento.
const GID=process.env.GOOGLE_CLIENT_ID||'',CERTS=process.env.GOOGLE_CERTS_URL||'https://www.googleapis.com/oauth2/v3/certs';
async function google(jwt){
  const[h,p,sig]=String(jwt).split('.'),dec=x=>JSON.parse(Buffer.from(x,'base64url'));
  const head=dec(h),c=dec(p),{keys}=await(await fetch(CERTS,{signal:AbortSignal.timeout(8000)})).json(),jwk=keys.find(k=>k.kid===head.kid);
  if(!GID||head.alg!=='RS256'||!jwk||!crypto.verify('RSA-SHA256',Buffer.from(h+'.'+p),crypto.createPublicKey({key:jwk,format:'jwk'}),Buffer.from(sig,'base64url')))return null;
  return c.aud===GID&&['accounts.google.com','https://accounts.google.com'].includes(c.iss)&&c.exp*1000>Date.now()&&c.sub?c:null;
}
//PUSH-START
// Alertas con la app cerrada (Web Push). Las claves VAPID se crean solas y se guardan en Upstash.
const b64=b=>Buffer.from(b).toString('base64url'),PUSH_HOSTS=/(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;
async function vapid(){
  let v=await kv('GET','vapid');
  if(!v){const jwk=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({format:'jwk'});await kv('SET','vapid',JSON.stringify(jwk),'NX');v=await kv('GET','vapid')}
  const jwk=JSON.parse(v);return{key:crypto.createPrivateKey({key:jwk,format:'jwk'}),pub:b64(Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x,'base64url'),Buffer.from(jwk.y,'base64url')]))};
}
function encrypt(sub,text){
  const ua=Buffer.from(sub.keys.p256dh,'base64url'),auth=Buffer.from(sub.keys.auth,'base64url'),e=crypto.createECDH('prime256v1'),as=e.generateKeys(),salt=crypto.randomBytes(16);
  const hk=(ikm,s,info,n)=>Buffer.from(crypto.hkdfSync('sha256',ikm,s,info,n));
  const ikm=hk(e.computeSecret(ua),auth,Buffer.concat([Buffer.from('WebPush: info\0'),ua,as]),32);
  const c=crypto.createCipheriv('aes-128-gcm',hk(ikm,salt,'Content-Encoding: aes128gcm\0',16),hk(ikm,salt,'Content-Encoding: nonce\0',12));
  const body=Buffer.concat([c.update(Buffer.concat([Buffer.from(text),Buffer.from([2])])),c.final(),c.getAuthTag()]);
  return Buffer.concat([salt,Buffer.from([0,0,16,0,65]),as,body]);
}
//PUSH-END
async function sendPush(sub,msg){
  const{key,pub}=await vapid(),part=o=>b64(JSON.stringify(o)),data=part({typ:'JWT',alg:'ES256'})+'.'+part({aud:new URL(sub.endpoint).origin,exp:Math.floor(Date.now()/1000)+43200,sub:'https://analytix-p2p-control.onrender.com'});
  const jwt=data+'.'+b64(crypto.sign('sha256',Buffer.from(data),{key,dsaEncoding:'ieee-p1363'}));
  const r=await fetch(sub.endpoint,{method:'POST',headers:{Authorization:`vapid t=${jwt}, k=${pub}`,'Content-Encoding':'aes128gcm',TTL:'3600',Urgency:'high'},body:encrypt(sub,JSON.stringify(msg)),signal:AbortSignal.timeout(8000)});
  return r.status;
}
// Precio que marca "lo más barato" de los últimos 7 días (percentil), con el historial del servidor.
function zoneOf(k,p){const h=(hist.get(k)||[]).filter(r=>Date.now()-r[0]<=7*864e5);if(h.length<100||h.at(-1)[0]-h[0][0]<864e5)return 0;const v=h.map(r=>r[1]).sort((a,b)=>a-b);return v[Math.floor((v.length-1)*p/100)]}
async function checkAlerts(){
  const all=await kv('HGETALL','alerts')||[];
  for(let i=0;i<all.length;i+=2)try{
    const id=all[i],a=JSON.parse(all[i+1]),[asset,fiat]=a.pair.split('/'),d=await quote(asset,fiat),m=a.mode==='m';
    const C=(m?d.sellBanks:d.buyBanks)||{},V=(m?d.buyBanks:d.sellBanks)||{},buy=m?d.sell:d.buy,sell=Math.max(0,...Object.values(V).map(x=>x.p));
    const bp=Number(a.bp)||0,sp=Number(a.sp)||0,fx=Number(a.fx)||0,t=Number(a.target)||0,cIn=p=>p*(1+bp/100)+fx,nOut=p=>p*(1-sp/100)-fx,f=x=>Math.round(x*100)/100;
    const zone=a.near>0?zoneOf(a.pair,a.near):0;let best=null;
    // Oportunidad: en un mismo banco, publicar compra y venta un centavo mejor que el primero y ganar la meta después de comisiones.
    for(const k of Object.keys(C))if(V[k]){const b=C[k].p+.01,s=V[k].p-.01,pc=(nOut(s)-cIn(b))/cIn(b)*100;if(s>b&&(!best||pc>best.pc))best={k,b,s,pc}}
    for(const[k,hit,title,text]of[['lastBuy',zone>0&&buy<=zone,'💰 Zona de compra',`${asset} a ${f(buy)} ${fiat}: entre el ${a.near}% más barato de los últimos 7 días.`],
      ['lastSell',a.sellAt>0&&sell>=a.sellAt,'💰 Zona de venta',`${asset} a ${f(sell)} ${fiat}: cumple tu meta de ganancia.`],
      ['lastOpp',!!a.opp&&t>0&&!!best&&best.pc>=t,'💡 Oportunidad',best?`En ${best.k}: compra a ${f(best.b)} y vende a ${f(best.s)}, ${f(best.pc)}% neto.`:'']]){
      if(!hit||Date.now()-(a[k]||0)<36e5)continue;
      const code=await sendPush(a.sub,{title,body:text});
      if(code===404||code===410){await kv('HDEL','alerts',id);break}
      if(code<300){a[k]=Date.now();await kv('HSET','alerts',id,JSON.stringify(a))}
    }
  }catch(e){console.error('alerta',e.message)}
}
ready.then(()=>setTimeout(()=>checkAlerts().catch(()=>{}),20000));
setInterval(()=>checkAlerts().catch(()=>{}),120000);
// v33: tus órdenes P2P terminadas, leídas de TU cuenta de Binance con la clave de solo lectura.
// La clave vive solo en las variables de Render; nunca llega al celular. Solo se lee: nada compra, vende ni mueve dinero.
// Binance solo se consulta cuando la app abierta lo pide (no hay consultas en bucle con el servidor solo).
const BKEY=process.env.BINANCE_API_KEY||'',BSEC=process.env.BINANCE_SECRET||process.env.BINANCE_API_SECRET||'',BUSER=String(process.env.BINANCE_P2P_USER||'').trim().toLowerCase(),BAPI=process.env.BINANCE_API_URL||'https://api.binance.com';
let bOff=0;const bCache=new Map();
const bErr=(c,m)=>({'-2015':'Binance rechazó la clave: revisa que tenga permiso de lectura y que no esté limitada a otra IP.','-2014':'La clave de Binance (BINANCE_API_KEY) no tiene el formato correcto.','-1022':'La firma no coincide: revisa BINANCE_SECRET.','-1021':'La hora del servidor no coincide con Binance. Intenta de nuevo.'})[String(c)]||('Binance respondió: '+String(m).slice(0,120));
async function bGet(pth,params,cr={k:BKEY,s:BSEC},method='GET'){
  for(let tries=0;;tries++){
    const q=new URLSearchParams({...params,recvWindow:'10000',timestamp:String(Date.now()+bOff)}).toString(),sig=crypto.createHmac('sha256',cr.s).update(q).digest('hex');
    const r=await fetch(`${BAPI}${pth}?${q}&signature=${sig}`,{method,headers:{'X-MBX-APIKEY':cr.k},signal:AbortSignal.timeout(12000)}),j=await r.json().catch(()=>({}));
    if(j.code===-1021&&!tries){try{const t=await(await fetch(BAPI+'/api/v3/time',{signal:AbortSignal.timeout(8000)})).json();bOff=t.serverTime-Date.now()}catch{}continue}
    if(!r.ok||(j.code!==undefined&&j.code!=='000000'&&j.code!==0&&j.code!=='0'))throw Error(bErr(j.code,j.msg||j.message||('HTTP '+r.status)));
    return j;
  }
}
async function p2pOrders(since,cr){
  const end=Date.now(),start=Math.max(since,end-90*864e5),out=[];
  for(const side of['BUY','SELL'])for(let a=start;a<end;a+=30*864e5){const b=Math.min(end,a+30*864e5);
    for(let page=1;page<=20;page++){
      const j=await bGet('/sapi/v1/c2c/orderMatch/listUserOrderHistory',{tradeType:side,startTimestamp:String(a),endTimestamp:String(b),page:String(page),rows:'100'},cr),d=Array.isArray(j.data)?j.data:[];
      for(const o of d)out.push({n:String(o.orderNumber||''),side:o.tradeType==='SELL'||o.tradeType==='BUY'?o.tradeType:side,asset:String(o.asset||''),fiat:String(o.fiat||''),qty:+o.amount||0,total:+o.totalPrice||0,price:+o.unitPrice||0,fee:+o.commission||0,status:String(o.orderStatus||''),t:+o.createTime||0,who:String(o.counterPartNickName||'').slice(0,40),pay:String(o.payMethodName||'').slice(0,40)});
      if(d.length<100)break;
    }}
  const seen=new Set();return out.filter(o=>/^\d{5,30}$/.test(o.n)&&o.status==='COMPLETED'&&o.qty>0&&o.price>0&&o.t>0&&!seen.has(o.n)&&seen.add(o.n));
}
// v33: claves de solo lectura de los empleados. Se guardan cifradas (AES-256-GCM con CLAVES_CIFRADO de Render),
// nunca se devuelven al celular y solo el dueño las pone o las quita.
const CIF=process.env.CLAVES_CIFRADO||'',cifKey=()=>crypto.createHash('sha256').update('analytix|'+CIF).digest();
function seal(o){const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',cifKey(),iv),ct=Buffer.concat([c.update(JSON.stringify(o)),c.final()]);return'v1:'+Buffer.concat([iv,c.getAuthTag(),ct]).toString('base64')}
function unseal(x){const b=Buffer.from(String(x).slice(3),'base64'),d=crypto.createDecipheriv('aes-256-gcm',cifKey(),b.subarray(0,12));d.setAuthTag(b.subarray(12,28));return JSON.parse(Buffer.concat([d.update(b.subarray(28)),d.final()]))}
async function empCred(u){const x=CIF&&await kv('GET','bkey:'+u);if(!x)return null;try{return unseal(x)}catch{return null}}
// Qué permite una clave: se avisa si puede operar y se rechaza si puede retirar o mover dinero.
async function perms(cr){const j=await bGet('/sapi/v1/account/apiRestrictions',{},cr);
  const bad=[],warn=[];if(j.enableWithdrawals)bad.push('retirar');if(j.enableInternalTransfer||j.permitsUniversalTransfer)bad.push('transferir');
  if(j.enableSpotAndMarginTrading)warn.push('operar en spot');if(j.enableMargin)warn.push('margen');if(j.enableFutures)warn.push('futuros');if(j.enableVanillaOptions)warn.push('opciones');
  return{read:j.enableReading!==false,bad,warn,ip:!!j.ipRestrict}}
let ownPerm=null;
// Lo que vino de Binance (ord) y las recargas del dueño (fund) quedan como estaban en el servidor: el empleado no los cambia ni los borra.
function protect(cur,inc){let nb=0;for(const k of Object.keys(cur||{})){if(!k.startsWith('ax2_')||typeof inc[k]!=='string')continue;let a,b;try{a=JSON.parse(cur[k]);b=JSON.parse(inc[k])}catch{continue}
  let ch=false;for(const L of['lots','sales']){const keep=(a[L]||[]).filter(x=>x&&(x.ord||x.fund));if(!keep.length)continue;b[L]=Array.isArray(b[L])?b[L]:[];
    for(const x of keep){const i=b[L].findIndex(y=>y&&y.id===x.id);if(i<0||JSON.stringify(b[L][i])!==JSON.stringify(x)){if(i<0)b[L].push(x);else b[L][i]=x;ch=true;nb++}if(b.del&&b.del[x.id]){delete b.del[x.id];if(!ch)nb++;ch=true}}}
  if(ch)inc[k]=JSON.stringify(b)}return nb}
// Registro de auditoría: cada cambio de dinero queda anotado en orden y encadenado con un sello (sha256).
// La app no tiene forma de borrarlo ni de cambiarlo; si alguien lo tocara en la base de datos, el sello ya no cuadra y la app lo avisa.
const aLocks=new Map();
const aHash=(prev,e)=>crypto.createHash('sha256').update(prev+JSON.stringify({n:e.n,t:e.t,by:e.by,act:e.act,d:e.d})).digest('hex');
async function audit(owner,by,act,d){if(!owner)return;const job=(aLocks.get(owner)||Promise.resolve()).catch(()=>{}).then(async()=>{
  const head=JSON.parse(await kv('GET','audith:'+owner)||'{"n":0,"h":""}'),e={n:head.n+1,t:new Date().toISOString(),by,act,d};e.h=aHash(head.h,e);
  await kv('RPUSH','audit:'+owner,JSON.stringify(e));await kv('SET','audith:'+owner,JSON.stringify({n:e.n,h:e.h}))});
  aLocks.set(owner,job);try{await job}catch(e){console.error('audit',e.message)}}
// Qué cambió entre lo guardado y lo nuevo: operaciones nuevas, cambiadas o borradas (sin ganancias).
function diffBooks(a,b){const out=[];const sm=(L,it)=>({id:it.id,k:L==='lots'?(it.fund?'recarga':'compra'):(it.tr?'envío':'venta'),qty:+it.qty||0,amt:Math.round((L==='lots'?(+it.qty||0)*(+it.price||0):+it.amt||0)*100)/100,price:+it.price||0,...(it.ord?{ord:String(it.ord)}:{}),...(it.who?{who:String(it.who).slice(0,40)}:{}),...(it.t?{at:it.t}:{})});
  for(const k of Object.keys(b||{})){if(!k.startsWith('ax2_'))continue;let x,y;try{x=JSON.parse(a?.[k]||'{}');y=JSON.parse(b[k])}catch{continue}
    for(const L of['lots','sales']){const m=new Map((x[L]||[]).filter(i=>i&&i.id).map(i=>[i.id,i]));
      for(const i of y[L]||[]){if(!i||!i.id||y.del?.[i.id])continue;const o=m.get(i.id);
        if(!o){if(!x.del?.[i.id])out.push({a:'nueva',p:k.slice(4),...sm(L,i)});continue}
        const ch=Object.keys({...o,...i}).filter(f=>!['u','alloc'].includes(f)&&JSON.stringify(o[f])!==JSON.stringify(i[f]));
        if(ch.length)out.push({a:'cambio',p:k.slice(4),...sm(L,i),campos:ch.slice(0,8),antes:Object.fromEntries(ch.slice(0,8).filter(f=>typeof o[f]!=='object').map(f=>[f,o[f]]))})}
      for(const id of Object.keys(y.del||{}))if(!x.del?.[id]&&m.has(id))out.push({a:'borrada',p:k.slice(4),...sm(L,m.get(id))})}}
  return out}
async function auditData(owner,by,who,act,before,after){const c=diffBooks(before,after);if(!c.length)return;
  for(let i=0;i<c.length;i+=60)await audit(owner,by,act,{u:who,cambios:c.slice(i,i+60)})}
async function account(req,res,p){
  const out=(code,o)=>send(res,code,'application/json',JSON.stringify(o));
  try{
    if(req.method==='POST'&&(p==='/api/register'||p==='/api/login')){
      const{user,pass}=await body(req),u=String(user||'').trim().toLowerCase(),pw=String(pass||'');
      if(!/^[a-z0-9_.-]{3,30}$/.test(u)||pw.length<8||pw.length>100)return out(400,{error:'Usuario de 3 a 30 letras o números, y contraseña de 8 o más.'});
      const ip=String(req.headers['x-forwarded-for']||req.socket.remoteAddress).split(',').at(-1).trim();
      if(p==='/api/register'){
        if(await limit('reg:'+ip,5,3600))return out(429,{error:'Demasiados registros. Espera una hora.'});
        const salt=crypto.randomBytes(16).toString('hex'),hash=(await scrypt(pw,salt,64)).toString('hex');
        if(!await kv('SET','user:'+u,JSON.stringify({salt,hash}),'NX'))return out(409,{error:'Ese usuario ya existe.'});
      }else{
        const fail='fail:'+u+':'+ip;
        if(Number(await kv('GET',fail))>=10)return out(429,{error:'Demasiados intentos. Espera 15 minutos.'});
        const rec=JSON.parse(await kv('GET','user:'+u)||'null');
        if(!rec||!crypto.timingSafeEqual(Buffer.from(rec.hash,'hex'),await scrypt(pw,rec.salt,64))){await limit(fail,10,900);return out(401,{error:'Usuario o contraseña incorrectos.'})}
        if(rec.off)return out(403,{error:'Tu cuenta está desactivada. Habla con el dueño del negocio.'});
      }
      const token=crypto.randomBytes(32).toString('hex');await kv('SET','sess:'+token,u,'EX',2592000);
      return out(200,{token,user:u});
    }
    if(p==='/api/google'&&req.method==='POST'){
      const c=await google((await body(req)).credential).catch(()=>null);
      if(!c)return out(401,{error:'No se pudo verificar tu cuenta de Google.'});
      if(c.email)await kv('SET','gmail:g:'+c.sub,String(c.email).trim().toLowerCase());const token=crypto.randomBytes(32).toString('hex');await kv('SET','sess:'+token,'g:'+c.sub,'EX',2592000);
      return out(200,{token,user:'g:'+c.sub,name:c.email||c.name});
    }
    const token=(req.headers.authorization||'').slice(7),u=/^[0-9a-f]{64}$/.test(token)&&await kv('GET','sess:'+token);
    if(!u)return out(401,{error:'Inicia sesión.'});
    const rec=u.startsWith('g:')?null:JSON.parse(await kv('GET','user:'+u)||'null');
    if(rec?.off)return out(401,{error:'Tu cuenta está desactivada.'});
    if(p==='/api/logout'&&req.method==='POST'){await kv('DEL','sess:'+token);return out(200,{})}
    if(p==='/api/data'&&req.method==='GET'){const since=new URL(req.url,'http://x').searchParams.get('v');
      if(since!==null&&Number(await kv('GET','ver:'+u))===Number(since))return out(200,{v:Number(since),same:true});
      return out(200,unpack(await kv('GET','data:'+u))||{v:0,data:{}})}
    if(p==='/api/data'&&req.method==='PUT'){
      const{v,data}=await body(req,6e6);if(!data||typeof data!=='object')return out(400,{error:'datos no válidos'});
      const job=(locks.get(u)||Promise.resolve()).catch(()=>{}).then(async()=>{
        const cur=unpack(await kv('GET','data:'+u))||{v:0,data:{}};
        const own=rec?.boss||u,nb=rec?.boss?protect(cur.data,data):0;
        if(nb)await audit(own,u,'bloqueado',{u,n:nb});
        if(cur.v===v){await auditData(own,u,u,'cambios',cur.data,data);await kv('SET','data:'+u,pack({v:v+1,data}));await kv('SET','ver:'+u,String(v+1));return out(200,nb?{v:v+1,data,merged:true}:{v:v+1})}
        // Otro celular guardó antes: se juntan los dos sin perder nada.
        if(!AXM)return out(409,{error:'Hay cambios de otro equipo.'});
        const merged=AXM.mergeData(cur.data,data);if(rec?.boss)protect(cur.data,merged);await auditData(own,u,u,'cambios',cur.data,merged);await kv('SET','data:'+u,pack({v:cur.v+1,data:merged}));await kv('SET','ver:'+u,String(cur.v+1));out(200,{v:cur.v+1,data:merged,merged:true});
      });
      locks.set(u,job);return await job;
    }
    if(p==='/api/push'){
      if(req.method==='GET')return out(200,{key:(await vapid()).pub});
      const{sub,rules}=await body(req),url=new URL(sub.endpoint),id=crypto.createHash('sha256').update(sub.endpoint).digest('hex');
      if(url.protocol!=='https:'||!PUSH_HOSTS.test(url.hostname))return out(400,{error:'Servicio de avisos no válido.'});
      if(req.method==='DELETE'){await kv('HDEL','alerts',id);return out(200,{})}
      if(req.method==='POST'&&/^[A-Z0-9]{2,6}\/[A-Z0-9]{2,6}$/.test(rules?.pair)){
        const old=JSON.parse(await kv('HGET','alerts',id)||'{}');
        const num=(x,lo,hi)=>Math.min(hi,Math.max(lo,Number(x)||0));
        await kv('HSET','alerts',id,JSON.stringify({u,sub:{endpoint:sub.endpoint,keys:sub.keys},pair:rules.pair,mode:rules.mode,sellAt:num(rules.sellAt,0,1e9),near:num(rules.near,0,50),target:num(rules.target,0,100),bp:num(rules.bp,0,50),sp:num(rules.sp,0,50),fx:num(rules.fx,0,1e6),opp:!!rules.opp,lastBuy:old.lastBuy,lastSell:old.lastSell,lastOpp:old.lastOpp}));
        return out(200,{});
      }
    }
    if(p==='/api/binance'&&req.method==='GET'){
      const qs=new URL(req.url,'http://x').searchParams,since=Number(qs.get('since')),who=String(qs.get('user')||'').toLowerCase();
      const on=!!(BKEY&&BSEC&&BUSER);let cr=null,target=u;
      if(who&&who!==u){ // el dueño pide las órdenes de un empleado suyo
        if(rec?.boss)return out(403,{error:'No permitido'});const t=unpack(await kv('GET','team:'+u))||{emps:{}};
        if(!(who in (t.emps||{})))return out(404,{error:'Ese empleado no es de tu equipo.'});cr=await empCred(who);target=who;
        if(!cr)return out(200,{mine:false,error:'Ese empleado no tiene clave de Binance.'});
      }else if(rec?.boss){cr=await empCred(u);if(!cr)return out(200,{on:false,mine:false,emp:true})}
      else{const em=u.startsWith('g:')?String(await kv('GET','gmail:'+u)||''):'';/* v34: con Google vale tu correo */if(!on)return out(200,{on,mine:false,keys:!!(BKEY&&BSEC),you:em||u});if(u!==BUSER&&(!em||em!==BUSER))return out(200,{on,mine:false,keys:true,you:em||u});cr={k:BKEY,s:BSEC}}
      if(qs.get('bal')){if(await limit('bal:'+target,60,3600))return out(429,{error:'Espera unos minutos.'});
        try{const j=await bGet('/sapi/v1/asset/get-funding-asset',{asset:'USDT'},cr,'POST'),a=(Array.isArray(j)?j:[]).find(x=>x.asset==='USDT')||{},n=x=>Number(x)||0;
          return out(200,{free:n(a.free),locked:n(a.locked)+n(a.freeze),total:n(a.free)+n(a.locked)+n(a.freeze)+n(a.withdrawing),at:Date.now()})}catch(e){return out(502,{error:e.message})}}
      if(!since){let warn=[];if(!who&&!rec?.boss){try{ownPerm??=await perms(cr);warn=[...ownPerm.bad,...ownPerm.warn]}catch{}}return out(200,{on:true,mine:true,warn,emp:!!rec?.boss})}
      if(await limit('bin:'+target,40,3600))return out(429,{error:'Demasiadas consultas a Binance. Espera unos minutos.'});
      const key=target+'|'+Math.floor(since/6e4)+'|'+Math.floor(Date.now()/6e4),c=bCache.get(key);
      try{const orders=c||await p2pOrders(since,cr);if(bCache.size>40)bCache.clear();bCache.set(key,orders);return out(200,{on:true,mine:true,orders,at:Date.now()})}
      catch(e){return out(502,{error:e.message})}
    }
    // Equipo: el dueño crea cuentas para sus empleados, les recarga USDT o pesos y les paga su comisión.
    if(p==='/api/me'&&req.method==='GET'){
      if(!rec?.boss){const t=unpack(await kv('GET','team:'+u))||{emps:{}},em=u.startsWith('g:')?String(await kv('GET','gmail:'+u)||''):'';return out(200,{user:u,boss:null,emps:Object.keys(t.emps||{}).length,code:em||u})}
      const t=unpack(await kv('GET','team:'+rec.boss))||{emps:{},pays:[],funds:[]},e=(t.emps||{})[u]||{};
      const all=[...(t.pays||[]),...(t.funds||[])].filter(x=>x.u===u);
      return out(200,{user:u,boss:rec.boss,name:e.name||u,pct:Number(e.pct)||0,deps:(t.deps||[]).filter(x=>x.u===u).slice(-60),pays:(t.pays||[]).filter(x=>x.u===u&&!x.void),funds:(t.funds||[]).filter(x=>x.u===u&&!x.void),voided:all.filter(x=>x.void)});
    }
    if(p==='/api/ack'&&req.method==='POST'){
      if(!rec?.boss)return out(403,{error:'Esto lo usa el empleado.'});
      const q=await body(req),key='team:'+rec.boss,ok=!!q.ok,note=String(q.note||'').slice(0,120);
      const job=(locks.get(key)||Promise.resolve()).catch(()=>{}).then(async()=>{const t={emps:{},pays:[],funds:[],...(unpack(await kv('GET',key))||{})};
        const x=[...t.pays,...t.funds].find(x=>x.id===q.id&&x.u===u&&!x.void);if(!x)return out(404,{error:'No encontrado'});
        x.ack={t:new Date().toISOString(),ok,note};await kv('SET',key,pack(t));
        await audit(rec.boss,u,ok?'confirma':'reclama',{u,id:x.id,tipo:x.kind?'recarga':x.k==='got'?'entrega':'pago',qty:x.qty,v:x.v,note});out(200,{ok:true})});
      locks.set(key,job);return await job}
    // v35: el empleado sube el comprobante de un depósito al dueño. Queda pendiente hasta que el dueño lo confirme.
    if(p==='/api/dep'&&req.method==='GET'){
      const id=String(new URL(req.url,'http://x').searchParams.get('id')||''),own=rec?.boss||u,t=unpack(await kv('GET','team:'+own))||{},d=(t.deps||[]).find(x=>x.id===id);
      if(!d||(rec?.boss&&d.u!==u))return out(404,{error:'No encontrado'});return out(200,{img:await kv('GET','depimg:'+id)||''})}
    if(p==='/api/dep'&&req.method==='POST'){
      if(!rec?.boss)return out(403,{error:'Esto lo usa el empleado.'});
      let q;try{q=await body(req,600000)}catch{return out(413,{error:'La foto es muy grande. Prueba con una captura.'})}
      const v=Number(q.v),at=Date.parse(q.at),img=String(q.img||''),ref=String(q.ref||'').replace(/[^A-Za-z0-9-]/g,'').slice(0,30),bank=String(q.bank||'').slice(0,40),note=String(q.note||'').slice(0,120);
      if(!(v>0&&v<1e9))return out(400,{error:'Monto no válido.'});if(isNaN(at)||at>Date.now()+864e5)return out(400,{error:'Fecha no válida.'});
      if(!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(img)||img.length>450000)return out(400,{error:'Falta la foto del comprobante.'});
      const key='team:'+rec.boss,job=(locks.get(key)||Promise.resolve()).catch(()=>{}).then(async()=>{const t={emps:{},pays:[],funds:[],deps:[],...(unpack(await kv('GET',key))||{})};t.deps??=[];
        if(!(u in t.emps))return out(403,{error:'No estás en el equipo.'});
        if(ref&&t.deps.some(x=>x.ref===ref&&x.st!=='no'))return out(409,{error:'Ese comprobante ya se subió (misma referencia).'});
        if(t.deps.some(x=>x.u===u&&x.v===v&&Math.abs(Date.parse(x.at)-at)<6e4&&x.st!=='no'))return out(409,{error:'Ya subiste un depósito igual.'});
        const d={id:newId(),u,t:new Date().toISOString(),at:new Date(at).toISOString(),v,bank,ref,note,st:'pend'};
        await kv('SET','depimg:'+d.id,img);t.deps.push(d);t.deps=t.deps.slice(-2000);await kv('SET',key,pack(t));
        await audit(rec.boss,u,'deposito',{u,id:d.id,v,at:d.at,bank,ref});out(200,{ok:true,id:d.id})});
      locks.set(key,job);return await job}
    if(p==='/api/audit'&&req.method==='GET'){
      const own=rec?.boss||u,sp=new URL(req.url,'http://x').searchParams,who=rec?.boss?u:String(sp.get('user')||'').toLowerCase();
      const raw=(await kv('LRANGE','audit:'+own,'0','-1'))||[],head=JSON.parse(await kv('GET','audith:'+own)||'{"n":0,"h":""}');
      let prev='',ok=true,bad=0,list=[];for(const r of raw){let e;try{e=JSON.parse(r)}catch{ok=false;continue}if(e.n!==(list.length?list.at(-1).n+1:1)||aHash(prev,e)!==e.h){ok=false;bad=bad||e.n||1}prev=e.h;list.push(e)}
      if(list.length!==head.n||(head.n&&prev!==head.h))ok=false;
      if(who)list=list.filter(e=>e.d?.u===who||e.by===who);
      return out(200,{ok,bad,n:head.n,entries:list.slice(-1500)})}
    if(p==='/api/team'){
      if(rec?.boss)return out(403,{error:'Solo el dueño ve el equipo.'});
      const key='team:'+u,read=async()=>({emps:{},pays:[],funds:[],...(unpack(await kv('GET',key))||{})});
      if(req.method==='GET'){const t=await read(),emps=[];
        for(const x of Object.keys(t.emps).slice(0,20)){const r=JSON.parse(await kv('GET','user:'+x)||'null');const bk=CIF?await kv('GET','bkey:'+x):null;let bin=null;if(bk){try{const c=unseal(bk);bin={t:c.t,warn:c.warn||[]}}catch{bin={t:0,broken:true}}}
        emps.push({user:x,...t.emps[x],off:!!r?.off,bin,data:unpack(await kv('GET','data:'+x))||{v:0,data:{}}})}
        return out(200,{emps,deps:(t.deps||[]).slice(-300),pays:t.pays.filter(x=>!x.void),funds:t.funds.filter(x=>!x.void),voided:[...t.pays,...t.funds].filter(x=>x.void).slice(-300)})}
      if(req.method!=='POST')return out(405,{error:'No permitido'});
      const q=await body(req,6e6),emp=String(q.user||'').trim().toLowerCase(),note=String(q.note||'').slice(0,80);
      const job=(locks.get(key)||Promise.resolve()).catch(()=>{}).then(async()=>{
        const t=await read(),mine=emp in t.emps,er=mine?JSON.parse(await kv('GET','user:'+emp)||'null'):null;
        if(q.op==='add'){
          const pw=String(q.pass||'');if(!USER.test(emp)||pw.length<8||pw.length>100)return out(400,{error:'Usuario de 3 a 30 letras o números, y contraseña de 8 o más.'});
          if(Object.keys(t.emps).length>=20)return out(400,{error:'Máximo 20 empleados.'});
          const salt=crypto.randomBytes(16).toString('hex'),hash=(await scrypt(pw,salt,64)).toString('hex');
          if(!await kv('SET','user:'+emp,JSON.stringify({salt,hash,boss:u}),'NX'))return out(409,{error:'Ese usuario ya existe. Elige otro.'});
          t.emps[emp]={name:String(q.name||emp).slice(0,40),pct:Math.min(90,Math.max(0,Number(q.pct)||0)),t:new Date().toISOString()};
        }else if(!mine&&q.op!=='undo')return out(404,{error:'Ese empleado no es de tu equipo.'});
        else if(q.op==='pct')t.emps[emp].pct=Math.min(90,Math.max(0,Number(q.pct)||0));
        else if(q.op==='name')t.emps[emp].name=String(q.name||emp).slice(0,40);
        else if(q.op==='pass'||q.op==='off'){if(!er||er.boss!==u)return out(404,{error:'No encontrado'});
          if(q.op==='pass'){const pw=String(q.pass||'');if(pw.length<8||pw.length>100)return out(400,{error:'Contraseña de 8 o más.'});er.salt=crypto.randomBytes(16).toString('hex');er.hash=(await scrypt(pw,er.salt,64)).toString('hex')}else er.off=!!q.off;
          await kv('SET','user:'+emp,JSON.stringify(er))}
        else if(q.op==='pay'){const v=Number(q.v);if(!(v>0&&v<1e9))return out(400,{error:'Monto no válido.'});t.pays.push({id:newId(),u:emp,t:new Date().toISOString(),v,note,k:q.k==='got'?'got':'pay'}) /* got = el empleado te entregó pesos */}
        else if(q.op==='fund'){const kind=q.kind==='dop'?'dop':'usdt',qty=Number(q.qty),cost=Number(q.cost),v=Number(q.v),pair=/^[A-Z0-9]{2,6}\/[A-Z0-9]{2,6}$/.test(q.pair)?q.pair:'USDT/DOP';
          if(kind==='usdt'?!(qty>0&&cost>0&&qty<1e9&&cost<1e9):!(v>0&&v<1e9))return out(400,{error:'Monto no válido.'});
          const ft=Date.parse(q.t),tt=ft&&ft<=Date.now()+3e5&&ft>=Date.now()-120*864e5?new Date(ft).toISOString():new Date().toISOString();
          t.funds.push({id:/^\d{10,20}$/.test(q.id)?q.id:newId(),u:emp,t:tt,kind,qty:kind==='usdt'?qty:0,cost:kind==='usdt'?cost:0,v:kind==='dop'?v:qty*cost,pair,note})}
        else if(q.op==='dep'){t.deps??=[];const d=t.deps.find(x=>x.id===q.id&&x.u===emp);if(!d)return out(404,{error:'No encontrado'});if(d.st!=='pend')return out(409,{error:'Ese depósito ya se revisó.'});
          d.done=new Date().toISOString();d.by=u;if(q.ok){d.st='ok';t.pays.push({id:newId(),u:emp,t:d.done,v:d.v,note:('Depósito confirmado'+(d.ref?' · ref '+d.ref:'')).slice(0,80),k:'got',dep:d.id,ack:{t:d.done,ok:true,note:'Subió el comprobante'}})}else{d.st='no';d.why=note}}
        else if(q.op==='bkey'){
          if(!CIF)return out(400,{error:'Falta poner CLAVES_CIFRADO en Render para guardar claves de empleados.'});
          const k=String(q.key||'').trim(),sc=String(q.secret||'').trim();if(!/^[A-Za-z0-9]{20,128}$/.test(k)||!/^[A-Za-z0-9]{20,128}$/.test(sc))return out(400,{error:'La clave o el secreto no tienen el formato de Binance.'});
          let pm;try{pm=await perms({k,s:sc})}catch(e){return out(400,{error:e.message})}
          if(pm.bad.length)return out(400,{error:'Esa clave puede '+pm.bad.join(' y ')+'. Por seguridad no la guardo: crea una de solo lectura.'});
          if(!pm.read)return out(400,{error:'Esa clave no tiene permiso de lectura.'});
          await kv('SET','bkey:'+emp,seal({k,s:sc,t:Date.now(),warn:pm.warn}));await audit(u,u,'binance_clave',{u:emp,warn:pm.warn});return out(200,{ok:true,warn:pm.warn})}
        else if(q.op==='bkeydel'){await kv('DEL','bkey:'+emp);await audit(u,u,'binance_quita',{u:emp});return out(200,{ok:true})}
        else if(q.op==='data'){ // el dueño trae las órdenes de un empleado a su cuenta: se juntan sin pisar nada
          if(!/^ax2_[A-Z0-9]{2,6}\/[A-Z0-9]{2,6}$/.test(q.key)||typeof q.value!=='string'||q.value.length>5e6||!AXM)return out(400,{error:'Datos no válidos.'});
          const cur=unpack(await kv('GET','data:'+emp))||{v:0,data:{}},merged=AXM.mergeData(cur.data,{[q.key]:q.value});protect(cur.data,merged);await auditData(u,u,emp,'binance',cur.data,merged);
          await kv('SET','data:'+emp,pack({v:cur.v+1,data:merged}));await kv('SET','ver:'+emp,String(cur.v+1));return out(200,{ok:true})}
        else if(q.op==='undo'){const x=[...t.pays,...t.funds].find(x=>x.id===q.id&&!x.void);if(!x)return out(404,{error:'No encontrado'});x.void={t:new Date().toISOString(),by:u,why:note};await audit(u,u,'anula',{u:x.u,id:x.id,tipo:x.kind?'recarga':x.k==='got'?'entrega':'pago',qty:x.qty,v:x.v,why:note})}
        else return out(400,{error:'Acción no válida.'});
        t.pays=t.pays.slice(-5000);t.funds=t.funds.slice(-5000);await kv('SET',key,pack(t));
        const lp=t.pays.at(-1),lf=t.funds.at(-1);
        if(q.op==='add')await audit(u,u,'empleado',{u:emp,name:t.emps[emp].name,pct:t.emps[emp].pct});
        else if(q.op==='pct')await audit(u,u,'comision',{u:emp,pct:t.emps[emp].pct});
        else if(q.op==='name')await audit(u,u,'nombre',{u:emp,name:t.emps[emp].name});
        else if(q.op==='pass')await audit(u,u,'clave_cuenta',{u:emp});
        else if(q.op==='off')await audit(u,u,'cuenta',{u:emp,off:!!q.off});
        else if(q.op==='pay')await audit(u,u,lp.k==='got'?'entrega':'pago',{u:emp,id:lp.id,v:lp.v,note:lp.note});
        else if(q.op==='dep'){const d=t.deps.find(x=>x.id===q.id);await audit(u,u,d.st==='ok'?'deposito_ok':'deposito_no',{u:emp,id:d.id,v:d.v,ref:d.ref,why:d.why})}
        else if(q.op==='fund')await audit(u,u,'recarga',{u:emp,id:lf.id,kind:lf.kind,qty:lf.qty,cost:lf.cost,v:lf.v,at:lf.t,note:lf.note});
        out(200,{ok:true});
      });
      locks.set(key,job);return await job;
    }
    out(404,{error:'No encontrado'});
  }catch(e){console.error(e.message);out(503,{error:'No se pudo conectar con la base de datos.'})}
}
http.createServer((req,res)=>{
  const route=req.url.split('?')[0];
  if(route==='/api/config')return send(res,200,'application/json',JSON.stringify({google:GID}));
  if(['/api/register','/api/login','/api/logout','/api/data','/api/google','/api/push','/api/me','/api/team','/api/binance','/api/ack','/api/audit','/api/dep'].includes(route))return account(req,res,route);
  if(req.method!=='GET'&&req.method!=='HEAD')return send(res,405,'text/plain','Method not allowed');
  let p=req.url.split('?')[0];
  if(p==='/healthz'||p==='/api/health')return send(res,200,'application/json',JSON.stringify({ok:true,db,service:'analytix-p2p-control',version:35,binance:!!(BKEY&&BSEC&&BUSER),awakeSince:new Date(started).toISOString(),lastSample:last,timestamp:new Date().toISOString()}));
  if(p==='/api/p2p'||p==='/api/history'){
    const q=new URLSearchParams(req.url.split('?')[1]),asset=q.get('asset'),fiat=q.get('fiat'),ok=/^[A-Z0-9]{2,6}$/;
    if(!ok.test(asset)||!ok.test(fiat))return send(res,400,'application/json','{"ok":false,"error":"par no válido"}');
    if(p==='/api/history')return ready.then(()=>send(res,200,'application/json',JSON.stringify({ok:true,saved:db==='ok',rows:(hist.get(asset+'/'+fiat)||[]).filter(r=>r[0]>(Number(q.get('since'))||0))})));
    const bank=q.get('bank')||'';
    if(!/^[A-Za-z0-9_-]{0,40}$/.test(bank))return send(res,400,'application/json','{"ok":false,"error":"banco no válido"}');
    if(flood(req))return send(res,429,'application/json','{"ok":false,"error":"demasiadas consultas, espera un minuto"}');
    const type=['m','u'].includes(q.get('type'))?q.get('type'):'';
    return quote(asset,fiat,bank,type).then(d=>send(res,200,'application/json',JSON.stringify(d)),e=>send(res,502,'application/json',JSON.stringify({ok:false,error:e.message})));
  }
  if(p==='/')p='/index.html';
  if(!Object.hasOwn(FILES,p))return send(res,404,'text/plain','Not found');
  try{serveFile(req,res,p)}catch(e){send(res,500,'text/plain','Error')}
}).listen(PORT,'0.0.0.0');
