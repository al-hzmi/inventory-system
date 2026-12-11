'use strict';
const assert=require('node:assert/strict');
const {createSessionManager,firestoreStore,TTL_MS}=require('../server/session-manager.cjs');
(async()=>{
 const docs=new Map(),tokens=new Map();let count=0,now=1800000000000;
 const db={
   collection(name){assert.equal(name,'private_account_sessions_v1');return {doc(uid){return uid}}},
   async runTransaction(fn){let staged;
     const result=await fn({async get(uid){return {exists:docs.has(uid),data:()=>structuredClone(docs.get(uid))}},set(uid,value){staged={uid,value:structuredClone(value)}}});
     if(staged)docs.set(staged.uid,staged.value);return result;
   }
 };
 const manager=createSessionManager({store:firestoreStore(db),verifyIdToken:async token=>tokens.get(token),
   randomId:()=> (++count).toString(16).padStart(64,'0'),clock:()=>now});
 async function login(uid,token){const info=await manager.issue(uid);tokens.set(token,{uid,...info.claims});return info.claims.batcoSid}
 const first=await login('alice','first'),second=await login('alice','second'),third=await login('bob','third');
 assert.equal(docs.get('alice').schema,2);
 assert.deepEqual(docs.get('alice').activeSessionExpiries,{[second]:now+TTL_MS,[first]:now+TTL_MS});
 await manager.revokeOther('first',second);
 assert.deepEqual(docs.get('alice').activeSessionExpiries,{[first]:now+TTL_MS});
 assert.deepEqual(docs.get('bob').activeSessionExpiries,{[third]:now+TTL_MS});
 await assert.rejects(()=>manager.assertActive('second'),/SESSION_REVOKED_OR_EXPIRED/);
 const fourth=await login('alice','fourth');
 await manager.revokeAllOthers('first');
 assert.equal(docs.get('alice').activeSessionExpiries[fourth],undefined);
 assert.equal(docs.get('alice').activeSessionExpiries[first],now+TTL_MS);
 now+=TTL_MS+1;
 assert(docs.get('alice').activeSessionExpiries[first]<now);
 await assert.rejects(()=>manager.assertActive('first'),/SESSION_REVOKED_OR_EXPIRED/);
 await manager.revokeSelf('third').catch(()=>{});
 console.log('PASS: atomic session index, cross-account isolation, single/bulk revocation and expiry');
})().catch(e=>{console.error(e);process.exitCode=1});
