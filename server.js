'use strict';
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const PORT=Number(process.env.PORT||10000);
// Funciona con los archivos dentro de public/ o sueltos en la raíz del repositorio.
const PUB=path.join(__dirname,'public'),FLAT=!fs.existsSync(path.join(PUB,'index.html'));
// Solo se sirven estos archivos.
const FILES={'/index.html':'text/html; charset=utf-8','/sw.js':'text/javascript; charset=utf-8','/manifest.webmanifest':'application/manifest+json','/icons/icon-192.png':'image/png','/icons/icon-512.png':'image/png'};
// Precios P2P: consulta que usa la web de Binance (no es una API oficial y puede cambiar).
const P2P=process.env.P2P_URL||'https://p2p.binance.com/bapi/c2c/v2/friendly/c2c/adv/search',cache=new Map();
async function side(asset,fiat,tradeType){
  const r=await fetch(P2P,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({asset,fiat,tradeType,page:1,rows:10,payTypes:[],publisherType:null}),signal:AbortSignal.timeout(8000)});
  if(!r.ok)throw Error('Binance respondió '+r.status);
  const v=((await r.json()).data||[]).filter(x=>Number(x?.adv?.price)>0).slice(0,5);
  if(!v.length)throw Error('sin anuncios para '+asset+'/'+fiat);
  const s=v.map(x=>Number(x.adv.price)).sort((a,b)=>a-b);
  return{price:s[Math.floor(s.length/2)],vol:Math.round(v.reduce((t,x)=>t+(Number(x.adv.surplusAmount)||0),0))};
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
function quote(asset,fiat){
  const k=asset+'/'+fiat,c=cache.get(k);
  if(c&&Date.now()-c.at<30000)return c.data;
  if(cache.size>200)cache.clear();
  // BUY = anuncios donde se compra; SELL = anuncios donde se vende.
  const data=Promise.all([side(asset,fiat,'BUY'),side(asset,fiat,'SELL')]).then(([b,s])=>{record(k,[Date.now(),s.price,b.price,s.vol,b.vol]);return{ok:true,buy:b.price,sell:s.price,sv:s.vol,bv:b.vol,at:new Date().toISOString()}});
  cache.set(k,{at:Date.now(),data});data.catch(()=>cache.delete(k));
  return data;
}
function send(res,code,type,body){res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer'});res.end(body)}
http.createServer((req,res)=>{
  if(req.method!=='GET'&&req.method!=='HEAD')return send(res,405,'text/plain','Method not allowed');
  let p=req.url.split('?')[0];
  if(p==='/healthz'||p==='/api/health')return send(res,200,'application/json',JSON.stringify({ok:true,db,service:'analytix-p2p-control',timestamp:new Date().toISOString()}));
  if(p==='/api/p2p'||p==='/api/history'){
    const q=new URLSearchParams(req.url.split('?')[1]),asset=q.get('asset'),fiat=q.get('fiat'),ok=/^[A-Z0-9]{2,6}$/;
    if(!ok.test(asset)||!ok.test(fiat))return send(res,400,'application/json','{"ok":false,"error":"par no válido"}');
    if(p==='/api/history')return ready.then(()=>send(res,200,'application/json',JSON.stringify({ok:true,saved:db==='ok',rows:(hist.get(asset+'/'+fiat)||[]).filter(r=>r[0]>(Number(q.get('since'))||0))})));
    return quote(asset,fiat).then(d=>send(res,200,'application/json',JSON.stringify(d)),e=>send(res,502,'application/json',JSON.stringify({ok:false,error:e.message})));
  }
  if(p==='/')p='/index.html';
  if(!Object.hasOwn(FILES,p))return send(res,404,'text/plain','Not found');
  const file=FLAT?path.join(__dirname,path.basename(p)):path.join(PUB,p);
  fs.readFile(file,(e,d)=>e?send(res,404,'text/plain','Not found'):send(res,200,FILES[p],d));
}).listen(PORT,'0.0.0.0');
