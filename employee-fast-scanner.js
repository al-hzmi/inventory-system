/* BATCO employee search: port of JARD production scanner db830b3.
   First valid read, native detector, rotated frames and same-stream ZXing. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.BatcoEmployeeFastScanner=api})(typeof window!=='undefined'?window:globalThis,()=>{
'use strict';
const nativeFormats=['ean_13','ean_8','upc_a','upc_e','code_128','code_39','code_93','itf','codabar','qr_code','data_matrix'];
const formats=['EAN_13','EAN_8','UPC_A','UPC_E','CODE_128','CODE_39','CODE_93','ITF','CODABAR','QR_CODE','DATA_MATRIX'];
// A full barcode is not a unique manufacturer prefix. BAT and AR labels
// share 5469835; only a complete, observed label can override collisions.
// Verified from photographed BATCO labels (14 and 17 Dec 2026).
// Missing catalog entries stay missing; never substitute a different SKU.
const verifiedLabels=Object.freeze({'5469835001654':'BAT-00165','6821654206617':'AR_20661','6864553142402':'AR_14240'});
const sharedPrefixes=new Set(['5469835','6864553']);
function candidates(raw,items,pro){
 if(!pro)return {reason:'unavailable',query:'',hits:[]};
 const code=pro.normalize(raw);
 if(!code||code.length>128||/[\x00-\x1f\x7f]/.test(code))return {reason:'invalid',query:'',hits:[]};
 if(/^(?:\d{8}|\d{12}|\d{13})$/.test(code)&&!pro.checksum(code))return {reason:'checksum',query:code,hits:[]};
 const skuOf=item=>pro.normalize(item.id||item.sku);
 const known=verifiedLabels[code];
 if(known)return {query:known,hits:items.filter(item=>skuOf(item)===known)};
 const exact=items.filter(item=>skuOf(item)===code);
 if(exact.length)return {query:code,hits:exact};
 if(/^\d{13}$/.test(code)&&sharedPrefixes.has(code.slice(0,7))){
  const number=Number(code.slice(7,12));
  const hits=items.filter(item=>{
   const m=skuOf(item).match(/^(?:AR|BAT)[_-](\d+)$/);
   return m&&Number(m[1])===number;
  });
  return {query:code,hits};
 }
 return {query:code,hits:[]};
}
function resolveBarcode(raw,items,pro){
 const result=candidates(raw,Array.isArray(items)?items:[],pro);
 const hits=result.hits;
 if(hits.length===1)return {item:hits[0],query:pro.normalize(hits[0].id||hits[0].sku),matched:true,reason:'matched'};
 return {item:null,query:result.query,matched:false,ambiguous:hits.length>1,reason:result.reason||(hits.length>1?'ambiguous':'missing')};
}
// Deduplicate the same SKU across warehouses, never deduplicate different
// prefixes that share a number. A branch change requires an explicit tap.
function resolveCatalogBarcode(raw,databases,warehouse,pro,archived=[]){
 const records=[];
 for(const branch of ['jeddah','riyadh']){
  for(const item of databases?.[branch]||[])records.push({id:item.id||item.sku,name:item.name||'',warehouse:branch,item});
 }
 for(const item of archived||[])records.push({id:item.id||item.sku,name:item.name||'',warehouse:null,item});
 const result=candidates(raw,records,pro);
 const groups=new Map();
 for(const hit of result.hits){
  const key=pro.normalize(hit.id);
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(hit);
 }
 const choices=[];
 for(const [query,hits] of groups){
  const current=hits.filter(h=>h.warehouse===warehouse);
  // Duplicate rows for the same SKU inside one branch cannot be disambiguated.
  if(current.length>1)continue;
  const hit=current[0]||hits.find(h=>h.warehouse&&hits.filter(x=>x.warehouse===h.warehouse).length===1)||hits.find(h=>!h.warehouse);
  if(hit)choices.push({query,warehouse:hit.warehouse||warehouse,name:hit.name,item:hit.item});
 }
 if(groups.size===1&&choices.length===1&&choices[0].warehouse===warehouse){
  return {...choices[0],matched:true,reason:'matched'};
 }
 const reason=result.reason||(groups.size>1?'ambiguous':groups.size===1?(choices.length?'elsewhere':'ambiguous'):'missing');
 return {query:result.query,matched:false,reason,choices};
}
function create({video,onRead,onError,loadZxing,env=globalThis,now=()=>Date.now()}){
 let active=true,stream=null,controls=null,timer=null,frame=0,canvas=null,zxingPromise=null;
 const stopTracks=s=>{try{s?.getTracks().forEach(t=>t.stop())}catch{}};
 const stop=()=>{if(!active)return;active=false;env.clearTimeout(timer);try{controls?.stop()}catch{}controls=null;
  const owned=stream;stream=null;stopTracks(owned);if(video.srcObject===owned){try{video.pause();video.srcObject=null}catch{}}};
 const accept=raw=>{if(!active||!onRead(raw))return false;stop();return true};
 function preload(){if(!zxingPromise){zxingPromise=Promise.resolve().then(loadZxing);zxingPromise.catch(()=>{})}return zxingPromise}
 async function startZxing(){
  const lib=await preload();if(!active)return;
  const hints=new Map([[lib.DecodeHintType.TRY_HARDER,true],[lib.DecodeHintType.POSSIBLE_FORMATS,formats.map(k=>lib.BarcodeFormat[k]).filter(v=>typeof v==='number')]]);
  const reader=new lib.BrowserMultiFormatReader(hints,{delayBetweenScanAttempts:90,delayBetweenScanSuccess:90});
  const next=await reader.decodeFromStream(stream,video,result=>{if(result&&active)accept(result.getText())});
  if(!active){try{next.stop()}catch{};return}controls=next;
 }
 async function start(){
  try{
   if(!env.navigator?.mediaDevices?.getUserMedia)throw Error('CAMERA_UNAVAILABLE');
   if(!env.BarcodeDetector)preload();
   const next=await env.navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1920},height:{ideal:1080},frameRate:{ideal:30}},audio:false});
   if(!active){stopTracks(next);return}
   stream=next;video.srcObject=stream;video.muted=true;video.playsInline=true;
   const track=stream.getVideoTracks()[0];
   try{if(track?.getCapabilities?.()?.focusMode?.includes('continuous'))Promise.resolve(track.applyConstraints({advanced:[{focusMode:'continuous'}]})).catch(()=>{})}catch{}
   await video.play();if(!active)return;
   if(!env.BarcodeDetector){await startZxing();return}
   let detector;
   try{
    let supported=nativeFormats;
    if(typeof env.BarcodeDetector.getSupportedFormats==='function'){const found=await env.BarcodeDetector.getSupportedFormats();supported=supported.filter(f=>found.includes(f))}
    if(!active)return;if(!supported.length)throw Error('NATIVE_FORMATS_UNAVAILABLE');
    detector=new env.BarcodeDetector({formats:supported});
   }catch{await startZxing();return}
   const started=now();preload();
   const schedule=()=>{if(active)timer=env.setTimeout(poll,75)};
   const poll=async()=>{
    if(!active)return;
    if(video.readyState>=2){try{
     const codes=await detector.detect(video);if(!active)return;
     for(const code of codes||[])if(accept(code.rawValue))return;
     if(++frame%4===0&&video.videoWidth>0&&video.videoHeight>0){
      const angle=[90,270,180][Math.floor(frame/4-1)%3],scale=Math.min(1,1100/Math.max(video.videoWidth,video.videoHeight));
      const w=Math.round(video.videoWidth*scale),h=Math.round(video.videoHeight*scale);
      canvas=canvas||env.document.createElement('canvas');canvas.width=angle===180?w:h;canvas.height=angle===180?h:w;
      const ctx=canvas.getContext('2d');
      if(ctx){ctx.translate(canvas.width/2,canvas.height/2);ctx.rotate(angle*Math.PI/180);ctx.drawImage(video,-w/2,-h/2,w,h);
       const rotated=await detector.detect(canvas);if(!active)return;for(const code of rotated||[])if(accept(code.rawValue))return}
     }
    }catch{}}
    if(!active)return;
    if(now()-started>=2200){try{await startZxing();return}catch{if(!active)return;zxingPromise=null}}
    schedule();
   };void poll();
  }catch(e){if(active){stop();onError?.(e)}}
 }
 return {start,stop,get active(){return active}};
}
return {create,resolveBarcode,resolveCatalogBarcode};
});
