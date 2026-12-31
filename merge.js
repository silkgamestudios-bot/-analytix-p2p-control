// Analytix P2P v32: junta los datos de dos equipos (dos celulares, o el celular y el servidor)
// sin perder nada. Cada compra, venta, banco, movimiento o cliente se queda con su versión más nueva;
// lo borrado se recuerda en "del" para que no vuelva a aparecer.
(function(root){
  'use strict';
  const LISTS=['lots','sales','banks','moves','clients'];
  const stamp=x=>Number(x&&x.u)||Date.parse(x&&x.edited)||0;
  function mergeBook(a,b){
    if(!a||typeof a!=='object')return b;if(!b||typeof b!=='object')return a;
    const out={...a,...b},del={};
    for(const src of[a.del,b.del])for(const[k,v]of Object.entries(src||{}))del[k]=Math.max(del[k]||0,Number(v)||0);
    for(const key of LISTS){
      const m=new Map();
      for(const list of[a[key],b[key]])for(const x of Array.isArray(list)?list:[]){
        if(!x||typeof x.id!=='string')continue;const o=m.get(x.id);
        if(!o||stamp(x)>=stamp(o))m.set(x.id,x);
      }
      const v=[...m.values()].filter(x=>!(del[x.id]>=stamp(x)&&del[x.id]>0));
      if(v.length||a[key]||b[key])out[key]=v;
    }
    for(const key of['set','market']){const x=a[key]||{},y=b[key]||{};out[key]=(Number(x.u)||0)>(Number(y.u)||0)?x:y}
    const log=new Map();for(const list of[a.log,b.log])for(const r of Array.isArray(list)?list:[])if(r&&r.date)log.set(r.date,r);
    out.log=[...log.values()].sort((x,y)=>Date.parse(x.date)-Date.parse(y.date)).slice(-2000);
    // Importación de Binance: se guarda hasta dónde ya se trajo (lo más reciente de los dos).
    if(a.imp||b.imp){const x=a.imp||{},y=b.imp||{};out.imp={...x,...y,last:Math.max(Number(x.last)||0,Number(y.last)||0)};if((Number(x.u)||0)>(Number(y.u)||0))out.imp.from=x.from}
    // Borrados de más de 120 días ya no hacen falta.
    const old=Date.now()-120*864e5;for(const k of Object.keys(del))if(del[k]<old)delete del[k];
    out.del=del;
    return out;
  }
  // Mapa clave de almacenamiento -> texto, como lo guarda la app.
  function mergeData(cur,inc){
    const out={...(cur||{})};
    for(const[k,v]of Object.entries(inc||{})){
      if(k.startsWith('ax2_')&&typeof out[k]==='string'&&typeof v==='string'){
        try{out[k]=JSON.stringify(mergeBook(JSON.parse(out[k]),JSON.parse(v)))}catch{out[k]=v}
      }else out[k]=v;
    }
    return out;
  }
  const api={mergeBook,mergeData};
  if(typeof module==='object'&&module.exports)module.exports=api;else root.AXM=api;
})(typeof self!=='undefined'?self:this);
