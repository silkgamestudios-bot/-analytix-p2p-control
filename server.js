'use strict';
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const ROOT=path.join(__dirname,'public'),PORT=Number(process.env.PORT||10000);
const MIME={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.webmanifest':'application/manifest+json','.png':'image/png'};
function send(res,code,type,body){res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer'});res.end(body)}
http.createServer((req,res)=>{try{
  if(req.method!=='GET'&&req.method!=='HEAD')return send(res,405,'text/plain','Method not allowed');
  let p=decodeURIComponent(req.url.split('?')[0]);
  if(p==='/healthz'||p==='/api/health')return send(res,200,'application/json',JSON.stringify({ok:true,service:'analytix-p2p-control',timestamp:new Date().toISOString()}));
  if(p==='/')p='/index.html';
  const file=path.join(ROOT,p);
  if(p.includes('\0')||!file.startsWith(ROOT+path.sep)||p.split('/').some(x=>x.startsWith('.')))return send(res,404,'text/plain','Not found');
  fs.readFile(file,(e,d)=>e?send(res,404,'text/plain','Not found'):send(res,200,MIME[path.extname(file)]||'application/octet-stream',d));
}catch{send(res,400,'text/plain','Bad request')}}).listen(PORT,'0.0.0.0');
