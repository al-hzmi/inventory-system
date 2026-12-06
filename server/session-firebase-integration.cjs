'use strict';
// Server-only composition for a native Firebase Auth migration. This module is
// not a Vercel route. Provisioned identity bindings MUST be private, trusted,
// and independently checked before deploying. Legacy browser proof is rejected.
const {randomBytes}=require('node:crypto');
const {createSessionManager,firestoreStore}=require('./session-manager.cjs');
const {createSessionTransport}=require('./session-transport.cjs');
const {createAuthorizedTransaction}=require('./session-authorized-transaction.cjs');
const fail=code=>{throw Object.assign(Error(code),{code})};
function createFirebaseSessionService({auth,db,origin,allowRequest,clock=Date.now,trustGeoHeaders=false}){
 if(typeof auth?.verifyIdToken!=='function'||typeof auth?.createCustomToken!=='function'||typeof db?.runTransaction!=='function'||typeof allowRequest!=='function')fail('SESSION_CONFIG_REQUIRED');
 const manager=createSessionManager({store:firestoreStore(db),verifyIdToken:(token,revoked)=>auth.verifyIdToken(token,revoked),randomId:()=>randomBytes(32).toString('hex'),clock});
 const handle=createSessionTransport({manager,origin,allowRequest});
 const authorizedTransaction=createAuthorizedTransaction({auth,db,clock});
 // This is called from the future trusted, rate-limited sign-in endpoint ONLY.
 // A native verified password token is necessary but not sufficient: an admin
 // must first bind the UID to a real BATCO account through a trusted process.
 // Auth time is consumed once across devices/refreshes; a replay cannot mint
 // another session. A failed issuance requires a new login, never a bypass.
 async function exchangeNativeLogin(token,headers={},trustedIngress){
  if(typeof token!=='string'||!token||token.length>16384)fail('AUTH_REQUIRED');
  if(await allowRequest(trustedIngress)!==true)fail('RATE_LIMITED');
  const principal=await auth.verifyIdToken(token,true);
  const uid=principal?.uid, at=principal?.auth_time, now=Math.floor(clock()/1000);
  if(typeof uid!=='string'||!uid||uid.length>128||uid.includes('/')||uid==='.'||uid==='..'||!Number.isSafeInteger(at)||at>now+5||now-at>120||principal.email_verified!==true||principal.firebase?.sign_in_provider!=='password'||principal.batcoSid!==undefined)fail('FRESH_VERIFIED_LOGIN_REQUIRED');
  const ref=db.collection('private_account_bindings_v1').doc(uid);
  await db.runTransaction(async tx=>{
   const snap=await tx.get(ref),binding=snap.exists?snap.data():null;
   if(!binding||binding.enabled!==true||typeof binding.accountId!=='string'||!binding.accountId||!['employee','admin','customer'].includes(binding.role))fail('ACCOUNT_NOT_PROVISIONED');
   if(Number(binding.lastSessionExchangeAuthTime||0)>=at)fail('LOGIN_ALREADY_EXCHANGED');
   tx.update(ref,{lastSessionExchangeAuthTime:at});
  });
  // No geo metadata unless the deployment has verified trusted ingress.
  const deviceHeaders={'user-agent':headers['user-agent']};
  if(trustGeoHeaders===true){deviceHeaders['x-vercel-ip-city']=headers['x-vercel-ip-city'];deviceHeaders['x-vercel-ip-country']=headers['x-vercel-ip-country']}
  const issued=await manager.issue(uid,deviceHeaders,(id,claims)=>auth.createCustomToken(id,claims));
  return {customToken:issued.credential,expiresAt:issued.expiresAt};
 }
 return {exchangeNativeLogin,handle,authorizedTransaction};
}
module.exports={createFirebaseSessionService};
