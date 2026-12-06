'use strict';
// Requires a local Firestore emulator and @firebase/rules-unit-testing, firebase.
// Do not point at production. Uses a demo project and a localhost-only endpoint.
const {initializeTestEnvironment,assertSucceeds,assertFails}=require('@firebase/rules-unit-testing');
const {doc,getDoc,setDoc}=require('firebase/firestore');
const fs=require('node:fs');
const path=require('node:path');
(async()=>{
 const host=process.env.FIRESTORE_EMULATOR_HOST||'';
 if(!/^(localhost|127\.0\.0\.1):\d+$/.test(host))throw Error('LOCAL_EMULATOR_REQUIRED');
 const [hostname,port]=host.split(':');
 const env=await initializeTestEnvironment({projectId:'demo-batco-session-qa',firestore:{host:hostname,port:Number(port),rules:fs.readFileSync(path.join(__dirname,'fixtures/session-qa.rules'),'utf8')}});
 const sid='a'.repeat(64),other='b'.repeat(64),future=Date.now()+600000;
 const ledger=(id,expiresAt)=>({schema:2,activeSessionExpiries:{[id]:expiresAt}});
 try{
  await env.withSecurityRulesDisabled(async ctx=>{
   await setDoc(doc(ctx.firestore(),'private_account_sessions_v1','alice'),ledger(sid,future));
   await setDoc(doc(ctx.firestore(),'private_account_sessions_v1','bob'),ledger(other,future));
   await setDoc(doc(ctx.firestore(),'qa_session_probe','alice'),{fixture:true});
  });
  const a=env.authenticatedContext('alice',{batcoSid:sid}).firestore();
  const b=env.authenticatedContext('bob',{batcoSid:other}).firestore();
  const old=env.authenticatedContext('alice').firestore();
  const forged=env.authenticatedContext('alice',{batcoSid:other}).firestore();
  const anon=env.unauthenticatedContext().firestore();
  await assertSucceeds(getDoc(doc(a,'qa_session_probe','alice')));
  await assertSucceeds(setDoc(doc(a,'qa_session_probe','alice'),{fixture:true}));
  await assertFails(getDoc(doc(b,'qa_session_probe','alice')));
  await assertFails(getDoc(doc(old,'qa_session_probe','alice')));
  await assertFails(getDoc(doc(forged,'qa_session_probe','alice')));
  await assertFails(getDoc(doc(anon,'qa_session_probe','alice')));
  await assertFails(getDoc(doc(a,'private_account_sessions_v1','alice')));
  await assertFails(setDoc(doc(a,'private_account_sessions_v1','alice'),ledger(sid,future)));
  await env.withSecurityRulesDisabled(ctx=>setDoc(doc(ctx.firestore(),'private_account_sessions_v1','alice'),{schema:2,activeSessionExpiries:{}}));
  await assertFails(getDoc(doc(a,'qa_session_probe','alice')));
  await assertFails(setDoc(doc(a,'qa_session_probe','alice'),{fixture:false}));
  await env.withSecurityRulesDisabled(ctx=>setDoc(doc(ctx.firestore(),'private_account_sessions_v1','alice'),ledger(sid,Date.now()-1000)));
  await assertFails(getDoc(doc(a,'qa_session_probe','alice')));
  console.log('PASS: emulator session rule contract');
 }finally{await env.cleanup()}
})().catch(e=>{console.error(e);process.exitCode=1});
