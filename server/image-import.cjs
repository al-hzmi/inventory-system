'use strict';
// Image imports use Git's non-force ref update as a compare-and-swap.
// Every retry starts from the latest immutable commit and index. Never force-push.
const HEX=/^[a-f0-9]{40}$/i;
const fail=(status,message)=>Object.assign(new Error(message),{status});
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const digits=s=>String(s).replace(/[٠-٩۰-۹]/g,d=>String('٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹'.indexOf(d)%10)).replace(/\D/g,'');
const stem=s=>String(s).replace(/\.(webp|png|jpe?g)$/i,'').toUpperCase().replace(/-/g,'_');
function validateEntries(entries){
 if(!Array.isArray(entries)||entries.length<1||entries.length>1000)throw fail(400,'عدد الصور غير صالح (الحد 1000 صورة).');
 const keys=new Set();
 return entries.map(e=>{
  const path=typeof e?.path==='string'?e.path:'',sha=typeof e?.sha==='string'?e.sha:'';
  if(!/^images\/[^/\\\x00-\x1f\x7f\t\r\n]{1,180}\.(webp|png|jpe?g)$/i.test(path)||path.includes('..')||/[,;]/.test(path)||!HEX.test(sha))throw fail(400,'يوجد اسم صورة أو مرجع غير صالح.');
  const file=path.slice(7),id=digits(stem(file)),key=stem(file);
  if(!id||keys.has(key))throw fail(400,'يوجد رقم صورة غير صالح أو أكثر من صورة للاسم نفسه.');
  keys.add(key);return {path,sha:sha.toLowerCase(),file,id,key};
 });
}
function rowFile(line){
 const raw=line.trim();if(!raw||raw.startsWith('#'))return '';
 const parts=raw.split(/\t|,|;/).map(s=>s.trim()).filter(Boolean);
 return parts.length>1?parts.slice(1).join(' '):parts[0]||'';
}
function mergeIndex(current,entries){
 // Retain original rows verbatim, including qualified/legacy identifiers,
 // and do not merge unrelated SKUs just because their numeric digits match.
 const replacement=new Map(entries.map(e=>[e.key,e]));
 const used=new Set(),out=[];
 for(const line of String(current||'').split(/\r?\n/)){
  if(!line.trim())continue;
  const key=stem(rowFile(line)),e=replacement.get(key);
  if(!e){out.push(line);continue;}
  // Preserve every existing declared alias and exact filename row.
  // If an extension or separator changes, retain its original index key.
  if(rowFile(line)===e.file){out.push(line);}
  else{const parts=line.trim().split(/\t|,|;/).map(s=>s.trim()).filter(Boolean);out.push((parts.length>1?parts[0]:e.id)+'\t'+e.file);}
  used.add(key);
 }
 for(const e of entries)if(!used.has(e.key))out.push(e.id+'\t'+e.file);
 return out.join('\n')+'\n';
}
function isRefConflict(e){return e?.status===409||(e?.status===422&&/fast.forward|reference update|reference.*changed|stale/i.test(String(e.message)));}
async function finalizeImages({gh,base,readText,branch,startHead,entries,sleep=delay,maxAttempts=5}){
 const incoming=validateEntries(entries);
 if(!HEX.test(startHead))throw fail(400,'مرجع بدء الرفع غير صالح. أعد اختيار الملف.');
 const refPath=base+'/git/ref/heads/'+encodeURIComponent(branch),writePath=base+'/git/refs/heads/'+encodeURIComponent(branch);
 const post=(path,body)=>gh(base+path,{method:'POST',body:JSON.stringify(body)});
 const getCommit=sha=>gh(base+'/git/commits/'+sha);
 let startFiles;
 async function imageFiles(commit){
  const root=await gh(base+'/git/trees/'+commit.tree.sha);
  const dir=root.tree.find(e=>e.path==='images'&&e.type==='tree');
  if(!dir)return new Map();
  const files=await gh(base+'/git/trees/'+dir.sha);
  if(files.truncated)throw fail(503,'تعذر التحقق من جميع الصور الحالية.');
  return new Map(files.tree.filter(e=>e.type==='blob').map(e=>['images/'+e.path,e.sha]));
 }
 for(let attempt=0;attempt<maxAttempts;attempt++){
  const head=(await gh(refPath)).object.sha;
  const commit=await getCommit(head);
  const list=await readText('data/images_list.txt',head);
  if(!list.sha)throw fail(503,'تعذر التحقق من فهرس الصور الحالي. لم يتم تعديل المكتبة.');
  const next=mergeIndex(list.text,incoming);
  let writes=incoming;
  if(head!==startHead){
   // No force overwrite of a concurrently replaced image. Nonoverlapping
   // writes are rebased automatically; identical retries are idempotent.
   if(!startFiles)startFiles=await imageFiles(await getCommit(startHead));
   const latest=await imageFiles(commit);
   for(const e of incoming){
    // A concurrently changed extension or spelling for the same SKU must
    // not be silently displaced either. Compare every matching logical path.
    const related=new Set([...startFiles.keys(),...latest.keys()].filter(p=>stem(p.slice(7))===e.key));
    for(const p of related){
     if(latest.get(p)!==startFiles.get(p)&&!(p===e.path&&latest.get(p)===e.sha))
      throw fail(409,'تم تعديل الصورة '+e.file+' من عملية أخرى. راجع الصورة وأعد اختيار الملف.');
    }
   }
   writes=incoming.filter(e=>latest.get(e.path)!==e.sha);
   if(!writes.length&&next===list.text)return {commitSha:head,uploaded:incoming.length,reused:true,attempts:attempt+1};
  }
  const listBlob=await post('/git/blobs',{content:Buffer.from(next,'utf8').toString('base64'),encoding:'base64'});
  const tree=await post('/git/trees',{base_tree:commit.tree.sha,tree:[...writes.map(e=>({path:e.path,mode:'100644',type:'blob',sha:e.sha})),{path:'data/images_list.txt',mode:'100644',type:'blob',sha:listBlob.sha}]});
  const created=await post('/git/commits',{message:'chore(images): admin image import ('+incoming.length+')',tree:tree.sha,parents:[head]});
  try{
   await gh(writePath,{method:'PATCH',body:JSON.stringify({sha:created.sha,force:false})});
   return {commitSha:created.sha,uploaded:incoming.length,attempts:attempt+1};
  }catch(e){
   if(!isRefConflict(e))throw e;
   if(attempt+1===maxAttempts)throw fail(409,'توجد تحديثات متزامنة مستمرة. الصور المرفوعة محفوظة في هذه الجلسة؛ اضغط رفع واعتماد مجددًا.');
   await sleep(200*(attempt+1));
  }
 }
}
module.exports={validateEntries,mergeIndex,finalizeImages,isRefConflict};
