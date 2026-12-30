'use strict';
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const PORT=Number(process.env.PORT||10000);
// Funciona con los archivos dentro de public/ o sueltos en la raíz del repositorio.
const PUB=path.join(__dirname,'public'),FLAT=!fs.existsSync(path.join(PUB,'index.html'));
// Solo se sirven estos archivos.
const FILES={'/index.html':'text/html; charset=utf-8','/sw.js':'text/javascript; charset=utf-8','/manifest.webmanifest':'application/manifest+json','/icons/icon-192.png':'image/png','/icons/icon-512.png':'image/png'};
function send(res,code,type,body){res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer'});res.end(body)}
http.createServer((req,res)=>{
  if(req.method!=='GET'&&req.method!=='HEAD')return send(res,405,'text/plain','Method not allowed');
  let p=req.url.split('?')[0];
  if(p==='/healthz'||p==='/api/health')return send(res,200,'application/json',JSON.stringify({ok:true,service:'analytix-p2p-control',timestamp:new Date().toISOString()}));
  if(p==='/')p='/index.html';
  if(!Object.hasOwn(FILES,p))return send(res,404,'text/plain','Not found');
  const file=FLAT?path.join(__dirname,path.basename(p)):path.join(PUB,p);
  fs.readFile(file,(e,d)=>e?send(res,404,'text/plain','Not found'):send(res,200,FILES[p],d));
}).listen(PORT,'0.0.0.0');
