'use strict';
// Integrated native Auth + Firestore emulator test. No production project,
// credentials, endpoints, employee accounts or documents may be used.
const assert=require('node:assert/strict');
const {generateKeyPairSync,randomBytes}=require('node:crypto');
const {initializeApp:adminInit,cert,deleteApp:adminDelete}=require('firebase-admin/app');
const {getAuth:adminAuth}=require('firebase-admin/auth');
const {getFirestore:adminDb}=require('firebase-admin/firestore');
const {initializeApp,deleteApp}=require('firebase/app');
const {getAuth,connectAuthEmulator,signInWithEmailAndPassword,signInWithCustomToken}=require('firebase/auth');
const {getFirestore,connectFirestoreEmulator,doc,getDocFromServer,setDoc,terminate}=require('firebase/firestore');
const {createFirebaseSessionService}=require('../server/session-firebase-integration.cjs');
const {createSessionClient}=require('../runtime/session-device-panel.js');
const projectId='demo-batco-session-qa',origin='https://inventory.example.test';
(async()=>{
 for(const name of ['FIRESTORE_EMULATOR_HOST','FIREBASE_AUTH_EMULATOR_HOST'])if(!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env[name]||''))throw Error('LOCAL_EMULATORS_REQUIRED');
 // Ephemeral RSA key for this process only: not a real Google credential.
 const privateKey=generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}}).privateKey;
 const admin=adminInit({projectId,credential:cert({projectId,clientEmail:'qa@'+projectId+'.iam.gserviceaccount.com',privateKey})});
 const auth=adminAuth(admin),db=adminDb(admin),apps=[];
 const password='Qa!'+randomBytes(24).toString('hex');
 const tag=randomBytes(5).toString('hex');
 const alice=await auth.createUser({email:'alice-'+tag+'@example.test',password,emailVerified:true});
 const bob=await auth.createUser({email:'bob-'+tag+'@example.test',password,emailVerified:true});
 const unknown=await auth.createUser({email:'unknown-'+tag+'@example.test',password,emailVerified:true});
 const bind=(uid,role)=>db.collection('private_account_bindings_v1').doc(uid).set({accountId:uid,enabled:true,role});
 await bind(alice.uid,'employee');await bind(bob.uid,'customer');
 await db.collection('qa_session_probe').doc(alice.uid).set({fixture:true});
 await db.collection('qa_session_probe').doc(bob.uid).set({fixture:true});
 const service=createFirebaseSessionService({auth,db,origin,allowRequest:async()=>true});
 const [host,port]=process.env.FIRESTORE_EMULATOR_HOST.split(':');
 async function device(user,label){
  const app=initializeApp({apiKey:'demo-key',projectId,authDomain:projectId+'.firebaseapp.com'},label+'-'+tag);
  const ca=getAuth(app);connectAuthEmulator(ca,'http://'+process.env.FIREBASE_AUTH_EMULATOR_HOST,{disableWarnings:true});
  const fs=getFirestore(app);connectFirestoreEmulator(fs,host,Number(port));apps.push({app,fs});
  const login=await signInWithEmailAndPassword(ca,user.email,password);
  const initialToken=await login.user.getIdToken();
  return {ca,fs,initialToken,client:createSessionClient({getIdToken:()=>ca.currentUser.getIdToken(),fetchImpl:async(url,req)=>{
   assert.equal(url,'/api/account-sessions');
   const r=await service.handle({method:req.method,headers:{origin,'content-type':req.headers['Content-Type'],authorization:req.headers.Authorization},body:req.body});
   return {ok:r.status===200,status:r.status,json:async()=>r.body};
  }})};
 }
 async function activate(d){
  const out=await service.exchangeNativeLogin(d.initialToken,{'user-agent':'iPhone Mobile Safari'},{test:true});
  await signInWithCustomToken(d.ca,out.customToken);
  const token=await d.ca.currentUser.getIdTokenResult(true);
  assert.match(token.claims.batcoSid,/^[0-9a-f]{64}$/);
  return token.claims.batcoSid;
 }
 async function deny(fn){await assert.rejects(fn,e=>/permission-denied|SESSION_INVALID|SESSION_REVOKED_OR_EXPIRED/.test(e.code||e.message))}
 try{
  const first=await device(alice,'a1');
  await deny(()=>getDocFromServer(doc(first.fs,'qa_session_probe',alice.uid)));
  const sid1=await activate(first);
  await assert.rejects(()=>service.exchangeNativeLogin(first.initialToken,{},{}),/LOGIN_ALREADY_EXCHANGED/);
  const customIdToken=await first.ca.currentUser.getIdToken();
  await assert.rejects(()=>service.exchangeNativeLogin(customIdToken,{},{}),/FRESH_VERIFIED_LOGIN_REQUIRED/);
  // Separate fresh sign-ins by at least one auth_time second.
  await new Promise(r=>setTimeout(r,1200));
  const second=await device(alice,'a2'),sid2=await activate(second);assert.notEqual(sid1,sid2);
  const other=await device(bob,'b1'),sidB=await activate(other);
  const unbound=await device(unknown,'u1');
  await assert.rejects(()=>service.exchangeNativeLogin(unbound.initialToken,{},{}),/ACCOUNT_NOT_PROVISIONED/);
  assert.equal((await first.client.list()).length,2);
  assert.equal((await first.client.list())[0].id,sid1);
  assert.equal((await other.client.list()).length,1);
  assert.equal((await other.client.list())[0].id,sidB);
  assert.equal((await getDocFromServer(doc(first.fs,'qa_session_probe',alice.uid))).exists(),true);
  assert.equal((await getDocFromServer(doc(second.fs,'qa_session_probe',alice.uid))).exists(),true);
  await deny(()=>getDocFromServer(doc(other.fs,'qa_session_probe',alice.uid)));
  await deny(()=>getDocFromServer(doc(first.fs,'private_account_sessions_v1',alice.uid)));
  await deny(()=>getDocFromServer(doc(first.fs,'private_account_bindings_v1',alice.uid)));
  await deny(()=>setDoc(doc(first.fs,'private_account_bindings_v1',alice.uid),{enabled:true,role:'admin'}));
  const oldToken=await second.ca.currentUser.getIdToken();
  const target=await first.client.revokeOther(sid2);assert.equal(target.revoked,1);
  await deny(()=>second.client.list());
  await deny(()=>getDocFromServer(doc(second.fs,'qa_session_probe',alice.uid)));
  await deny(()=>setDoc(doc(second.fs,'qa_session_probe',alice.uid),{fixture:false}));
  await deny(()=>service.authorizedTransaction(oldToken,()=>{throw Error('MUTATION_MUST_NOT_RUN')}));
  await second.ca.currentUser.getIdToken(true);
  await deny(()=>second.client.list());
  assert.equal((await first.client.list()).length,1);
  assert.equal((await other.client.list()).length,1);
  await new Promise(r=>setTimeout(r,1200));
  const third=await device(alice,'a3');await activate(third);
  assert.equal((await first.client.revokeAllOthers()).revoked,1);
  await deny(()=>third.client.list());
  assert.equal((await first.client.list())[0].id,sid1);
  const saved=await service.authorizedTransaction(await first.ca.currentUser.getIdToken(),(tx,who)=>{
   assert.equal(who.uid,alice.uid);tx.set(db.collection('qa_session_probe').doc(who.uid),{fixture:true,authorized:true});return true;
  });assert.equal(saved,true);
  assert.equal((await getDocFromServer(doc(first.fs,'qa_session_probe',alice.uid))).data().authorized,true);
  assert.equal((await first.client.logout()).revoked,1);await deny(()=>first.client.list());
  assert.equal((await other.client.list()).length,1);
  console.log('PASS: real Auth emulator sign-ins, private account binding, one-use exchange, two-device isolation, custom token refresh, database and server mutation revocation, preserve current device, logout');
 }finally{
  await Promise.allSettled(apps.map(async d=>{await terminate(d.fs);await deleteApp(d.app)}));
  await db.terminate();await adminDelete(admin);
 }
})().catch(e=>{console.error(e);process.exitCode=1});
