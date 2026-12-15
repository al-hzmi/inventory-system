/* Bounded concurrent image uploads, resumable while the same ZIP is open.
   No secrets or image data persisted by this helper. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.BatcoImageUpload=api})(typeof window!=='undefined'?window:globalThis,()=>{
'use strict';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const keyOf=name=>String(name).replace(/\.(webp|png|jpe?g)$/i,'').toUpperCase().replace(/-/g,'_');
async function retry(fn,{pause=sleep,attempts=3}={}){
 for(let n=0;n<attempts;n++){try{return await fn()}catch(e){const status=e?.status;if(n+1===attempts||!(status===0||status===429||status>=500))throw e;await pause(600*2**n);}}
}
async function upload({rows,session,post,encode,onProgress=()=>{},parallel=4,pause=sleep}){
 if(!rows.length||rows.length>1000)throw Error('عدد الصور غير صالح.');
 const seen=new Set();
 for(const row of rows){const key=keyOf(row.name);if(!row.id||seen.has(key)||!/^([^/\\\x00-\x1f\x7f]{1,180})\.(webp|png|jpe?g)$/i.test(row.name)||(row.name.includes('..')||/[,;]/.test(row.name)))throw Error('اسم صورة غير صالح أو مكرر: '+row.name);seen.add(key)}
 if(!session.start)session.start=await retry(()=>post({action:'start',protocol:2}),{pause});
 const start=session.start;
 if(!(session.blobs instanceof Map))session.blobs=new Map();
 let cursor=0,done=rows.filter(row=>session.blobs.has(row.name)).length,failed=null;
 onProgress(done,rows.length,'upload');
 async function worker(){
  while(!failed&&cursor<rows.length){
   const row=rows[cursor++];if(session.blobs.has(row.name))continue;
   try{
    const bytes=new Uint8Array(await row.entry.async('arraybuffer'));
    if(!bytes.length||bytes.byteLength>3*1024*1024)throw Error('الصورة '+row.name+' فارغة أو أكبر من 3MB.');
    const encoded=encode(bytes);
    const blob=await retry(()=>post({action:'blob',contentBase64:encoded}),{pause});
    if(!/^[a-f0-9]{40}$/i.test(blob.sha||''))throw Error('لم يتم تأكيد رفع '+row.name);
    session.blobs.set(row.name,{path:'images/'+row.name,sha:blob.sha});
    onProgress(++done,rows.length,'upload');
   }catch(e){if(!failed)failed=e;}
  }
 }
 await Promise.all(Array.from({length:Math.min(Math.max(1,parallel),4,rows.length)},worker));
 if(failed)throw failed;
 const entries=rows.map(row=>session.blobs.get(row.name));
 if(entries.some(e=>!e))throw Error('بعض الصور لم تُرفع بعد.');
 onProgress(done,rows.length,'finalize');
 return retry(()=>post({action:'finalize',headSha:start.headSha,branch:start.branch,entries}),{pause});
}
return {upload,retry};
});
