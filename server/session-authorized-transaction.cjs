'use strict';
const SID=/^[0-9a-f]{64}$/;
const fail=code=>{throw Object.assign(Error(code),{code})};
// This helper is for server-side business mutations, never client writes.
// Admin SDK bypasses Firestore rules: read session authorization in the SAME
// transaction as the mutation so revocation and a protected commit serialize.
function createAuthorizedTransaction({auth,db,clock=Date.now}){
  if(typeof auth?.verifyIdToken!=='function'||typeof db?.runTransaction!=='function')fail('AUTH_CONFIG_REQUIRED');
  return async function authorizedTransaction(token,operation){
    if(typeof token!=='string'||!token||token.length>16384||typeof operation!=='function')fail('AUTH_REQUIRED');
    const identity=await auth.verifyIdToken(token,true);
    const {uid,batcoSid:sid}=identity||{};
    if(typeof uid!=='string'||!uid||uid.length>128||uid.includes('/')||uid==='.'||uid==='..'||typeof sid!=='string'||!SID.test(sid))fail('AUTH_REQUIRED');
    // The operation must enforce its business-specific permissions and
    // use only tx for all database writes; it can be retried by Firestore.
    return db.runTransaction(async tx=>{
      const snap=await tx.get(db.collection('private_account_sessions_v1').doc(uid));
      const data=snap.exists?snap.data():null;
      const expiry=data?.activeSessionExpiries?.[sid];
      const now=clock();
      if(data?.schema!==2||!Number.isSafeInteger(expiry)||expiry<=now||!Array.isArray(data.rows))fail('SESSION_REVOKED_OR_EXPIRED');
      const row=data.rows.find(r=>r.id===sid);
      if(!row||row.revokedAt!==null||row.expiresAt!==expiry)fail('SESSION_REVOKED_OR_EXPIRED');
      return operation(tx,Object.freeze({uid,sid,expiresAt:expiry}));
    });
  };
}
module.exports={createAuthorizedTransaction};
