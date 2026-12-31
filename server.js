'use strict';
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const PORT=Number(process.env.PORT||10000);
// Funciona con los archivos dentro de public/ o sueltos en la raíz del repositorio.
const PUB=path.join(__dirname,'public'),FLAT=!fs.existsSync(path.join(PUB,'index.html'));
// Solo se sirven estos archivos.
const FILES={'/index.html':'text/html; charset=utf-8','/sw.js':'text/javascript; charset=utf-8','/manifest.webmanifest':'application/manifest+json','/icons/icon-192.png':'image/png','/icons/icon-512.png':'image/png'};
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
  return{banks,ads:v.slice(0,10).map(({adv:a,advertiser:u={}})=>({n:String(u.nickName||'Anunciante').slice(0,30),u:String(u.userNo||''),p:num(a.price),min:num(a.minSingleTransAmount),max:num(a.dynamicMaxSingleTransAmount||a.maxSingleTransAmount),qty:num(a.surplusAmount),pay:(a.tradeMethods||[]).map(m=>m.tradeMethodName||m.identifier).filter(Boolean).slice(0,3).join(', '),orders:num(u.monthOrderCount),rate:num(u.monthFinishRate)})),price:s[Math.floor(s.length/2)],best:s[0],vol:Math.round(top.reduce((t,x)=>t+num(x.adv.surplusAmount),0))};
}
// Historial permanente en Upstash (el disco de Render Free se borra). Claves: variables de entorno.
const DB=process.env.UPSTASH_REDIS_REST_URL,TOKEN=process.env.UPSTASH_REDIS_REST_TOKEN,hist=new Map(),MAX=8640; // 30 días
let db=DB&&TOKEN?'conectando':'sin configurar';
async function redis(...cmd){
  if(!DB||!TOKEN)return null;
  try{const r=await fetch(DB,{method:'POST',headers:{Authorization:'Bearer '+TOKEN},body:JSON.stringify(cmd),signal:AbortSignal.timeout(8000)});
    if(!r.ok)throw Error(r.status);const out=(await r.json()).result;db='ok';return out}
  catch(e){db='error '+e.message;return null}
}
async function load(){
  for(const k of((await redis('SMEMBERS','pairs'))||[]).slice(0,20))hist.set(k,((await redis('LRANGE','hist:'+k,0,-1))||[]).map(x=>JSON.parse(x)));
}
function record(k,row){
  const h=hist.get(k)||[];hist.set(k,h);
  if(h.length&&row[0]-h.at(-1)[0]<29e4)return;
  h.push(row);if(h.length>MAX)h.shift();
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
function body(req){return new Promise((ok,no)=>{let size=0;const c=[];req.on('data',d=>{size+=d.length;if(size>900000){no(Error('grande'));req.destroy()}else c.push(d)});req.on('end',()=>{try{ok(JSON.parse(Buffer.concat(c)))}catch(e){no(e)}});req.on('error',no)})}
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
async function checkAlerts(){
  const all=await kv('HGETALL','alerts')||[];
  for(let i=0;i<all.length;i+=2)try{
    const id=all[i],a=JSON.parse(all[i+1]),[asset,fiat]=a.pair.split('/'),d=await quote(asset,fiat),m=a.mode==='m';
    const precios=o=>Object.values(o||{}).map(x=>x.p),C=precios(m?d.sellBanks:d.buyBanks),V=precios(m?d.buyBanks:d.sellBanks);
    if(!C.length||!V.length)continue;
    const buy=Math.min(...C),sell=Math.max(...V); // igual que el boletín: lo mejor entre todos los bancos
    for(const[k,hit,title,text]of[['lastBuy',a.buyAt>0&&buy<=a.buyAt,'💰 Zona de compra',`${asset} a ${buy} ${fiat}, cerca de tu compra más baja.`],['lastSell',a.sellAt>0&&sell>=a.sellAt,'💰 Zona de venta',`${asset} a ${sell} ${fiat}: cumple tu meta de ganancia.`]]){
      if(!hit||Date.now()-(a[k]||0)<36e5)continue;
      const code=await sendPush(a.sub,{title,body:text});
      if(code===404||code===410){await kv('HDEL','alerts',id);break}
      if(code<300){a[k]=Date.now();await kv('HSET','alerts',id,JSON.stringify(a))}
    }
  }catch(e){console.error('alerta',e.message)}
}
setInterval(()=>checkAlerts().catch(()=>{}),120000);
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
      }
      const token=crypto.randomBytes(32).toString('hex');await kv('SET','sess:'+token,u,'EX',2592000);
      return out(200,{token,user:u});
    }
    if(p==='/api/google'&&req.method==='POST'){
      const c=await google((await body(req)).credential).catch(()=>null);
      if(!c)return out(401,{error:'No se pudo verificar tu cuenta de Google.'});
      const token=crypto.randomBytes(32).toString('hex');await kv('SET','sess:'+token,'g:'+c.sub,'EX',2592000);
      return out(200,{token,user:'g:'+c.sub,name:c.email||c.name});
    }
    const token=(req.headers.authorization||'').slice(7),u=/^[0-9a-f]{64}$/.test(token)&&await kv('GET','sess:'+token);
    if(!u)return out(401,{error:'Inicia sesión.'});
    if(p==='/api/logout'&&req.method==='POST'){await kv('DEL','sess:'+token);return out(200,{})}
    if(p==='/api/data'&&req.method==='GET')return out(200,JSON.parse(await kv('GET','data:'+u)||'{"v":0,"data":{}}'));
    if(p==='/api/data'&&req.method==='PUT'){
      const{v,data}=await body(req);if(!data||typeof data!=='object')return out(400,{error:'datos no válidos'});
      const job=(locks.get(u)||Promise.resolve()).catch(()=>{}).then(async()=>{
        const cur=JSON.parse(await kv('GET','data:'+u)||'{"v":0}');
        if(cur.v!==v)return out(409,{error:'Hay cambios de otro equipo.'});
        await kv('SET','data:'+u,JSON.stringify({v:v+1,data}));out(200,{v:v+1});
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
        await kv('HSET','alerts',id,JSON.stringify({u,sub:{endpoint:sub.endpoint,keys:sub.keys},pair:rules.pair,mode:rules.mode,buyAt:Number(rules.buyAt)||0,sellAt:Number(rules.sellAt)||0,lastBuy:old.lastBuy,lastSell:old.lastSell}));
        return out(200,{});
      }
    }
    out(404,{error:'No encontrado'});
  }catch(e){console.error(e.message);out(503,{error:'No se pudo conectar con la base de datos.'})}
}
http.createServer((req,res)=>{
  const route=req.url.split('?')[0];
  if(route==='/api/config')return send(res,200,'application/json',JSON.stringify({google:GID}));
  if(['/api/register','/api/login','/api/logout','/api/data','/api/google','/api/push'].includes(route))return account(req,res,route);
  if(req.method!=='GET'&&req.method!=='HEAD')return send(res,405,'text/plain','Method not allowed');
  let p=req.url.split('?')[0];
  if(p==='/healthz'||p==='/api/health')return send(res,200,'application/json',JSON.stringify({ok:true,db,service:'analytix-p2p-control',timestamp:new Date().toISOString()}));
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
  const file=FLAT?path.join(__dirname,path.basename(p)):path.join(PUB,p);
  fs.readFile(file,(e,d)=>e?send(res,404,'text/plain','Not found'):send(res,200,FILES[p],d));
}).listen(PORT,'0.0.0.0');
