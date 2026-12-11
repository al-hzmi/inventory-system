'use strict';
const assert=require('node:assert/strict');
const {createSessionClient}=require('../runtime/session-device-panel.js');
(async()=>{
 const a='a'.repeat(64),b='b'.repeat(64);let calls=[],rows=[{id:a,isCurrent:true,status:'active'},{id:b,isCurrent:false,status:'active'}],status=200;
 const client=createSessionClient({getIdToken:async()=>'valid.token.signature',fetchImpl:async(url,req)=>{
  assert.equal(url,'/api/account-sessions');assert.equal(req.cache,'no-store');assert.equal(req.headers.Authorization,'Bearer valid.token.signature');
  const body=JSON.parse(req.body);calls.push(body);
  if(status!==200)return {ok:false,status,json:async()=>({error:'TEST'})};
  if(body.action==='revoke-other')rows=rows.filter(r=>r.id!==body.target);
  if(body.action==='revoke-others')rows=rows.filter(r=>r.isCurrent);
  return {ok:true,status:200,json:async()=>({data:body.action==='list'?rows:{revoked:1}})};
 }});
 assert.equal((await client.list()).length,2);
 await assert.rejects(()=>client.revokeOther(a),/CURRENT_SESSION_PROTECTED/);
 assert.equal(calls.filter(x=>x.action==='revoke-other').length,0);
 await client.revokeOther(b);assert.equal((await client.list()).length,1);
 assert.deepEqual(calls.find(x=>x.action==='revoke-other'),{action:'revoke-other',target:b});
 await client.revokeAllOthers();assert.deepEqual(calls.at(-1),{action:'revoke-others'});
 status=401;await assert.rejects(()=>client.list(),/SESSION_INVALID/);
 status=200;rows=[{id:b,isCurrent:false,status:'active'}];await assert.rejects(()=>client.list(),/SESSION_SERVICE_UNAVAILABLE/);
 console.log('PASS: authenticated session client, current-device guard, strict list validation and confirmed revocation');
})().catch(e=>{console.error(e);process.exitCode=1});
