'use strict';
const assert=require('node:assert/strict');
const {createSessionManager}=require('../server/session-manager.cjs');
const {createSessionTransport,requireActiveSession}=require('../server/session-transport.cjs');
(async()=>{
 const origin='https://inventory.example.test';
 const accounts=new Map(),tokens=new Map();let n=0,allowed=true,limiterCalls=0;
 const manager=createSessionManager({
   store:{async transact(uid,op){const r=op(structuredClone(accounts.get(uid)||[]));if(r.rows!==undefined)accounts.set(uid,structuredClone(r.rows));return r.result}},
   verifyIdToken:async(t,revoked)=>{assert.equal(revoked,true);if(!tokens.has(t))throw Object.assign(Error('invalid'),{code:'auth/invalid-id-token'});return tokens.get(t)},
   randomId:()=> (++n).toString(16).padStart(64,'0'),clock:()=>1800000000000
 });
 async function login(uid,t){const a=await manager.issue(uid);tokens.set(t,{uid,...a.claims});return a.claims.batcoSid}
 const a=await login('alice','a.a.a'),b=await login('alice','b.b.b'),c=await login('bob','c.c.c');
 assert.throws(()=>createSessionTransport({manager,origin}),/SESSION_TRANSPORT_CONFIG_REQUIRED/);
 const handle=createSessionTransport({manager,origin,allowRequest:async()=>{limiterCalls++;return allowed}});
 const request=(body,token='a.a.a',extra={})=>({method:'POST',headers:{origin,'content-type':'application/json',authorization:'Bearer '+token},body,...extra});
 const r=await handle(request({action:'list'}));assert.equal(r.status,200);assert.equal(r.body.data.length,2);assert.equal(r.body.data[0].id,a);assert.match(r.headers['Cache-Control'],/no-store/);
 assert.equal((await handle(request({action:'list',uid:'bob'}))).status,400);
 assert.equal((await handle(request({action:'revoke-other',target:b,current:a}))).status,400);
 assert.equal((await handle(request({action:'revoke-other',target:a}))).status,409);
 assert.equal((await handle(request({action:'revoke-other',target:c}))).status,404);
 assert.equal((await handle(request({action:'list'},'fake.fake.fake'))).status,401);
 assert.equal((await handle(request({action:'list'},'a.a.a',{method:'GET'}))).status,405);
 assert.equal((await handle(request({action:'list'},'a.a.a',{headers:{origin:'https://evil.example'}}))).status,403);
 assert.equal((await handle(request({action:'list'},'a.a.a',{headers:{origin,'content-type':'text/plain',authorization:'Bearer a.a.a'}}))).status,415);
 allowed=false;assert.equal((await handle(request({action:'revoke-others'}))).status,429);allowed=true;
 assert.equal((await handle(request({action:'revoke-others'}))).body.data.revoked,1);
 assert.equal((await handle(request({action:'list'},'b.b.b'))).status,401);
 await assert.rejects(()=>requireActiveSession(manager,{authorization:'Bearer b.b.b'}),/SESSION_REVOKED_OR_EXPIRED/);
 assert.equal((await requireActiveSession(manager,{authorization:'Bearer a.a.a'})).sid,a);
 assert.equal((await handle(request({action:'list'},'c.c.c'))).body.data[0].id,c);
 assert.equal((await handle(request({action:'logout'}))).status,200);
 assert.equal((await handle(request({action:'list'}))).status,401);
 assert(limiterCalls>0);
 console.log('PASS: strict API payload, auth, origin, rate limit, account isolation, current-device protection, revoked-token enforcement, no-store');
})().catch(e=>{console.error(e);process.exitCode=1});
