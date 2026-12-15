'use strict';
const assert=require('node:assert/strict');
const {validateEntries,mergeIndex,finalizeImages}=require('../server/image-import.cjs');
const {upload}=require('../image-upload-client.js');
const fs=require('node:fs');
const hex=n=>n.toString(16).padStart(40,'0');
const label=(name,n)=>({path:'images/'+name,sha:hex(n)});
const original='00165\tBAT_00165.webp\n165\tAR_165.webp\n# keep\n';
assert.equal(mergeIndex(original,validateEntries([label('BAT_00165.png',10),label('BA_165.webp',11)])),'00165\tBAT_00165.png\n165\tAR_165.webp\n# keep\n165\tBA_165.webp\n');
assert.throws(()=>validateEntries([label('BAT_00165.webp',1),label('BAT-00165.png',2)]),/أكثر/);
assert.throws(()=>validateEntries([label('../bad.webp',1)]));
assert.throws(()=>validateEntries([label('BA,123.webp',1)]));
assert.equal(mergeIndex('SKU165\tBAT_00165.webp\n00165\tBAT_00165.webp\n',validateEntries([label('BAT_00165.png',10)])),'SKU165\tBAT_00165.png\n00165\tBAT_00165.png\n');
const real=fs.readFileSync('data/images_list.txt','utf8'),realMerged=mergeIndex(real,validateEntries([label('TEST_7654321.webp',100)]));
for(const line of real.trimEnd().split(/\r?\n/))assert(realMerged.includes(line+'\n'));
function fixture({overlap=false,already=false,extension=false,missingIndex=false}={}){
 let head=hex(1),next=20,refAttempts=0,forced=false;const states=new Map(),trees=new Map(),blobs=new Map();
 const entry=label('BAT_00165.webp',12),old=label('AR_165.webp',5),concurrent=label('BA_999.webp',13);
 const createState=(id,files,list,rootId=hex(next++))=>{states.set(id,{tree:{sha:rootId}});trees.set(rootId,{files:new Map(files),list});};
 createState(head,[[old.path,old.sha]],'165\tAR_165.webp\n');
 const startHead=head;
 const latest=()=>{head=hex(2);const files=[[old.path,old.sha],[concurrent.path,concurrent.sha]];if(overlap)files.push([entry.path,hex(99)]);if(extension)files.push(['images/BAT_00165.png',hex(98)]);if(already)files.push([entry.path,entry.sha]);createState(head,files,'165\tAR_165.webp\n999\tBA_999.webp\n'+(already?'00165\tBAT_00165.webp\n':''));};
 const gh=async(path,options={})=>{
  const method=options.method||'GET',body=options.body?JSON.parse(options.body):{};
  if(method==='GET'&&path.includes('/git/ref/heads/'))return {object:{sha:head}};
  if(method==='GET'&&path.includes('/git/commits/'))return states.get(path.split('/').at(-1));
  if(method==='GET'&&path.includes('/git/trees/')){const id=path.split('/').at(-1);if(id.startsWith('img-'))return {tree:[...trees.get(id.slice(4)).files].map(([p,sha])=>({path:p.slice(7),sha,type:'blob'}))};return {tree:[{path:'images',type:'tree',sha:'img-'+id}]};}
  if(method==='POST'&&path.endsWith('/git/blobs')){const sha=hex(next++);blobs.set(sha,Buffer.from(body.content,'base64').toString());return {sha};}
  if(method==='POST'&&path.endsWith('/git/trees')){const sha=hex(next++),prev=trees.get(body.base_tree),files=new Map(prev.files);let list=prev.list;for(const e of body.tree)if(e.path==='data/images_list.txt')list=blobs.get(e.sha);else files.set(e.path,e.sha);trees.set(sha,{files,list});return {sha};}
  if(method==='POST'&&path.endsWith('/git/commits')){const sha=hex(next++);states.set(sha,{tree:{sha:body.tree},parent:body.parents[0]});return {sha};}
  if(method==='PATCH'){refAttempts++;forced=body.force;if(refAttempts===1&&!already){latest();throw Object.assign(Error('Update is not a fast forward'),{status:422});}assert.equal(states.get(body.sha).parent,head);head=body.sha;return {};}
  throw Error('Unexpected '+method+' '+path);
 };
 if(already)latest();
 const run=()=>finalizeImages({gh,base:'/repos/test/test',readText:async(_,id)=>({sha:missingIndex?'':hex(8),text:missingIndex?'':trees.get(states.get(id).tree.sha).list}),branch:'main',startHead,entries:[entry],sleep:async()=>{}});
 return {run,stats:()=>({head,refAttempts,forced,...trees.get(states.get(head).tree.sha)})};
}
(async()=>{
 const a=fixture(),result=await a.run();assert.equal(result.attempts,2);assert.equal(a.stats().forced,false);assert(a.stats().list.includes('999\tBA_999.webp'));assert(a.stats().list.includes('00165\tBAT_00165.webp'));assert.equal(a.stats().files.size,3);
 const b=fixture({overlap:true});await assert.rejects(b.run,/عملية أخرى/);assert.equal(b.stats().files.get('images/BAT_00165.webp'),hex(99));
 const x=fixture({extension:true});await assert.rejects(x.run,/عملية أخرى/);assert.equal(x.stats().files.get('images/BAT_00165.png'),hex(98));
 const missing=fixture({missingIndex:true});await assert.rejects(missing.run,/فهرس الصور الحالي/);assert.equal(missing.stats().refAttempts,0);
 const c=fixture({already:true});assert.equal((await c.run()).reused,true);assert.equal(c.stats().refAttempts,0);
 let active=0,peak=0,blobCalls=0,finalizeCalls=0,startCalls=0,failFinalize=true;
 const rows=Array.from({length:65},(_,i)=>({name:'BA_'+(100+i)+'.webp',id:String(100+i),entry:{async:async()=>new Uint8Array([i]).buffer}}));
 const session={};
 const post=async p=>{if(p.action==='start'){startCalls++;return {headSha:hex(1),branch:'main'}}if(p.action==='blob'){active++;peak=Math.max(peak,active);blobCalls++;await new Promise(r=>setTimeout(r,2));active--;return {sha:hex(Number(p.contentBase64)+100)}}if(p.action==='finalize'){finalizeCalls++;assert.equal(p.entries.length,65);if(failFinalize)throw Object.assign(Error('conflict'),{status:409});return {uploaded:65}}};
 const opts={rows,session,post,encode:b=>String(b[0]),pause:async()=>{}};
 await assert.rejects(()=>upload(opts),/conflict/);assert.equal(blobCalls,65);assert.equal(peak,4);
 failFinalize=false;assert.equal((await upload(opts)).uploaded,65);assert.equal(blobCalls,65);assert.equal(startCalls,1);assert.equal(finalizeCalls,2);
 console.log('PASS: 65 images, four concurrent workers, resume without repeat uploads, stale ref rebase, collision preservation, no force push, overlapping image protected, idempotent retry');
})().catch(e=>{console.error(e);process.exitCode=1});
