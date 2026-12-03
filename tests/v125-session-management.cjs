'use strict';
const {createSessionManager, metadataOf, TTL_MS, MAX_ACTIVE}=require('../server/session-manager.cjs');
const assert=require('node:assert/strict');
(async()=>{
 let now=1_800_000_000_000, counter=0, writes=0;
 const rows=new Map(), tokens=new Map();
 const store={async transact(uid,op){
   const out=op(structuredClone(rows.get(uid)||[]));
   if(out.rows!==undefined){rows.set(uid,structuredClone(out.rows));writes++;}
   return structuredClone(out.result);
 }};
 const manager=createSessionManager({store,clock:()=>now,randomId:()=>(++counter).toString(16).padStart(64,'0'),
   verifyIdToken:async(t,revoked)=>{assert.equal(revoked,true);if(!tokens.has(t))throw Error('INVALID_TOKEN');return tokens.get(t)}});
 async function login(uid,t,headers={}){
   const x=await manager.issue(uid,headers);tokens.set(t,{uid,...x.claims});return x.claims.batcoSid;
 }
 const first=await login('alice','a1',{'user-agent':'iPhone Mobile Safari','x-vercel-ip-city':'Jeddah','x-vercel-ip-country':'SA'});
 const second=await login('alice','a2',{'user-agent':'Android Chrome Mobile','x-vercel-ip-city':'Riyadh','x-vercel-ip-country':'SA'});
 const other=await login('bob','b1');
 let a=await manager.list('a1');assert.equal(a.length,2);assert.equal(a[0].id,first);assert.equal(a[0].isCurrent,true);assert.equal(a[0].device.location.city,'Jeddah');
 assert.equal(a[0].device.location.accuracy,'approximate_ip');assert.equal(a[1].device.os,'Android');
 assert.equal((await manager.list('b1')).length,1);
 await assert.rejects(()=>manager.revokeOther('a1',other),/SESSION_NOT_FOUND/);
 await assert.rejects(()=>manager.revokeOther('a1',first),/CURRENT_SESSION_PROTECTED/);
 await assert.rejects(()=>manager.list('forged'),/INVALID_TOKEN/);
 tokens.set('legacy',{uid:'alice'});await assert.rejects(()=>manager.list('legacy'),/SESSION_TOKEN_REQUIRED/);
 let oldWrites=writes;await manager.heartbeat('a1');assert.equal(writes,oldWrites);
 now+=6*60*1000;await manager.heartbeat('a1');assert.equal(writes,oldWrites+1);
 assert.deepEqual(await manager.revokeOther('a1',second),{revoked:1});
 assert.deepEqual(await manager.revokeOther('a1',second),{revoked:0});
 await assert.rejects(()=>manager.assertActive('a2'),/SESSION_REVOKED_OR_EXPIRED/);
 const third=await login('alice','a3');const fourth=await login('alice','a4');
 assert.equal((await manager.revokeAllOthers('a1')).revoked,2);
 assert.equal((await manager.list('a1')).length,1);
 assert.equal((await manager.list('b1')).length,1);
 await assert.rejects(()=>manager.heartbeat('a3'),/SESSION_REVOKED_OR_EXPIRED/);
 await assert.rejects(()=>manager.list('a4'),/SESSION_REVOKED_OR_EXPIRED/);
 assert.notEqual(third,fourth);
 const meta=metadataOf({'user-agent':'Windows Chrome','x-vercel-ip-city':'%E2%80%AEParis','x-vercel-ip-country':'FR','x-forwarded-for':'123.45.67.89','latitude':42});
 assert.equal(meta.location.city,'Paris');assert(!JSON.stringify(meta).includes('123.45.67.89'));assert(!('latitude' in meta));
 for(let i=0;i<MAX_ACTIVE;i++)await login('limit','l'+i);
 await assert.rejects(()=>manager.issue('limit'),/SESSION_LIMIT/);
 now+=TTL_MS+1;await assert.rejects(()=>manager.assertActive('a1'),/SESSION_REVOKED_OR_EXPIRED/);
 await login('alice','a5');await manager.revokeSelf('a5');await assert.rejects(()=>manager.list('a5'),/SESSION_REVOKED_OR_EXPIRED/);
 console.log('PASS: account isolation, current-device protection, single/bulk revoke, revoked-token rejection, expiry, bounded metadata and heartbeat');
})().catch(e=>{console.error(e);process.exitCode=1});
