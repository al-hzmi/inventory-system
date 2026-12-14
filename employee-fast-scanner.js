/* BATCO employee search: port of JARD production scanner db830b3.
   First valid read, native detector, rotated frames and same-stream ZXing. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.BatcoEmployeeFastScanner=api})(typeof window!=='undefined'?window:globalThis,()=>{
'use strict';
const nativeFormats=['ean_13','ean_8','upc_a','upc_e','code_128','code_39','code_93','itf','codabar','qr_code','data_matrix'];
const formats=['EAN_13','EAN_8','UPC_A','UPC_E','CODE_128','CODE_39','CODE_93','ITF','CODABAR','QR_CODE','DATA_MATRIX'];
function resolveBarcode(raw,items,pro){
 if(!pro)return {matched:false,reason:'unavailable',query:''};
 const code=pro.normalize(raw);
 if(!code||code.length>128||/[\x00-\x1f\x7f]/.test(code))return {matched:false,reason:'invalid',query:''};
 if(/^(?:\d{8}|\d{12}|\d{13})$/.test(code)&&!pro.checksum(code))return {matched:false,reason:'checksum',query:code};
 const result=pro.lookup(code,items,item=>item.id||item.sku);
 return {...result,reason:result.matched?'matched':result.ambiguous?'ambiguous':'missing'};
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
return {create,resolveBarcode};
});
