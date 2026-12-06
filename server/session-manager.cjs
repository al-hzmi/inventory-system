'use strict';

// Server-only, deliberately not wired to public routes or legacy client identity.
// Only call issue() after a trusted server has authenticated the account.
const MAX_ACTIVE = 30;
const MAX_ROWS = 60;
const TTL_MS = 30 * 24 * 60 * 60 * 1000;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const TOUCH_MS = 5 * 60 * 1000;
const SID = /^[0-9a-f]{64}$/;
const fail = code => { const e = new Error(code); e.code = code; throw e; };
function uidOf(uid) {
  if (typeof uid !== 'string' || !uid || uid.length > 128 || uid.includes('/') || uid === '.' || uid === '..') fail('INVALID_UID');
  return uid;
}
function identityOf(decoded) {
  // decoded must come exclusively from Admin Auth verifyIdToken, not from a client body.
  const uid = uidOf(decoded?.uid);
  const sid = decoded?.batcoSid;
  if (typeof sid !== 'string' || !SID.test(sid)) fail('SESSION_TOKEN_REQUIRED');
  return {uid,sid};
}
function safeText(v,max) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,max);
}
function metadataOf(headers = {}) {
  const ua = safeText(headers['user-agent'],512);
  const os = /iPhone|iPad|iPod/i.test(ua) ? 'iOS/iPadOS' : /Android/i.test(ua) ? 'Android' :
    /Windows/i.test(ua) ? 'Windows' : /Macintosh|Mac OS X/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : 'Unknown';
  const browser = /Edg|EdgiOS|EdgA/i.test(ua) ? 'Edge' : /SamsungBrowser/i.test(ua) ? 'Samsung Internet' :
    /Chrome|CriOS/i.test(ua) ? 'Chrome' : /Firefox|FxiOS/i.test(ua) ? 'Firefox' : /Safari/i.test(ua) ? 'Safari' : 'Unknown';
  // Only consume these headers when the integration has verified they are overwritten by the trusted ingress.
  // Never store the full IP, GPS, raw user agent, or request-supplied latitude/longitude.
  const country = safeText(headers['x-vercel-ip-country'],2).toUpperCase();
  let city = safeText(headers['x-vercel-ip-city'],100);
  try { city = safeText(decodeURIComponent(city),80); } catch { city = ''; }
  return {os,browser,deviceType:/iPad|Tablet/i.test(ua)?'tablet':/Mobile|iPhone|Android/i.test(ua)?'mobile':ua?'desktop':'unknown',
    location:{city,country:/^[A-Z]{2}$/.test(country)?country:'',accuracy:'approximate_ip'}};
}
function active(r, now) {
  return r && r.revokedAt === null && Number.isFinite(r.expiresAt) && r.expiresAt > now;
}
function prune(rows, now) {
  return rows.filter(r => active(r,now) || (r.revokedAt ?? r.expiresAt) > now-RETENTION_MS)
    .sort((a,b)=>Number(active(b,now))-Number(active(a,now)) || b.lastSeenAt-a.lastSeenAt)
    .slice(0,MAX_ROWS);
}
function view(r, sid, now) {
  return {id:r.id,isCurrent:r.id===sid,device:r.device,createdAt:r.createdAt,lastSeenAt:r.lastSeenAt,
    expiresAt:r.expiresAt,status:active(r,now)?'active':r.revokedAt!==null?'revoked':'expired'};
}
function createSessionManager({store, verifyIdToken, randomId, clock=Date.now}) {
  if (!store?.transact || typeof verifyIdToken !== 'function' || typeof randomId !== 'function') fail('SESSION_CONFIG_REQUIRED');
  async function run(token, op) {
    if (typeof token !== 'string' || !token || token.length > 16384) fail('SESSION_TOKEN_REQUIRED');
    const identity = identityOf(await verifyIdToken(token, true));
    return store.transact(identity.uid, existing => {
      const now = clock(), rows = prune(Array.isArray(existing)?existing:[], now);
      const self = rows.find(r=>r.id===identity.sid);
      if (!active(self, now)) fail('SESSION_REVOKED_OR_EXPIRED');
      return op({rows,self,now,sid:identity.sid,uid:identity.uid});
    });
  }
  return {
    // Internal API: verifiedUid must be provided by the future trusted login service only.
    async issue(verifiedUid, trustedHeaders={}, prepareCredential) {
      const uid=uidOf(verifiedUid);
      const sid=randomId();
      if(typeof sid!=='string'||!SID.test(sid)) fail('INVALID_GENERATED_SESSION');
      // Mint before persisting. Do not return the credential until the ledger commit succeeds.
      const credential=prepareCredential===undefined?undefined:await prepareCredential(uid,{batcoSid:sid});
      return store.transact(uid, existing=>{
        const now=clock(), rows=prune(Array.isArray(existing)?existing:[],now);
        if(rows.some(r=>r.id===sid)) fail('SESSION_ID_COLLISION');
        if(rows.filter(r=>active(r,now)).length>=MAX_ACTIVE) fail('SESSION_LIMIT');
        rows.unshift({id:sid,device:metadataOf(trustedHeaders),createdAt:now,lastSeenAt:now,expiresAt:now+TTL_MS,revokedAt:null});
        return {rows:prune(rows,now),result:{uid,claims:{batcoSid:sid},expiresAt:now+TTL_MS,...(credential===undefined?{}:{credential})}};
      });
    },
    async list(token) {
      return run(token,({rows,now,sid})=>({result:rows.filter(r=>active(r,now)).map(r=>view(r,sid,now))
        .sort((a,b)=>Number(b.isCurrent)-Number(a.isCurrent)||b.lastSeenAt-a.lastSeenAt)}));
    },
    async assertActive(token) {
      return run(token,({self,now,uid,sid})=>({result:{uid,sid,expiresAt:self.expiresAt,checkedAt:now}}));
    },
    async heartbeat(token) {
      return run(token,({rows,self,now,sid})=>{
        if(now-self.lastSeenAt<TOUCH_MS)return {result:view(self,sid,now)};
        const updated={...self,lastSeenAt:now};
        return {rows:rows.map(r=>r.id===sid?updated:r),result:view(updated,sid,now)};
      });
    },
    async revokeOther(token, target) {
      if(typeof target!=='string'||!SID.test(target))fail('INVALID_SESSION');
      return run(token,({rows,now,sid})=>{
        if(target===sid)fail('CURRENT_SESSION_PROTECTED');
        const match=rows.find(r=>r.id===target);
        if(!match)fail('SESSION_NOT_FOUND');
        if(!active(match,now))return {result:{revoked:0}};
        return {rows:rows.map(r=>r.id===target?{...r,revokedAt:now}:r),result:{revoked:1}};
      });
    },
    async revokeAllOthers(token) {
      return run(token,({rows,now,sid})=>{
        let revoked=0;
        const next=rows.map(r=>{if(r.id!==sid&&active(r,now)){revoked++;return {...r,revokedAt:now}}return r});
        return revoked?{rows:next,result:{revoked}}:{result:{revoked:0}};
      });
    },
    async revokeSelf(token) {
      return run(token,({rows,now,sid})=>({rows:rows.map(r=>r.id===sid?{...r,revokedAt:now}:r),result:{revoked:1}}));
    }
  };
}
// Adapter expects an authenticated Admin Firestore instance. Never instantiate it in a browser.
// The entire collection must be inaccessible to direct client reads/writes, including broad rules.
function firestoreStore(db) {
  return {transact(uid, operation) {
    const ref=db.collection('private_account_sessions_v1').doc(uidOf(uid));
    return db.runTransaction(async tx=>{
      const doc=await tx.get(ref);
      const data=doc.exists?doc.data():{};
      const outcome=operation(data.rows);
      if(outcome.rows!==undefined){
        // Single atomic write: revoke removes the session from the authorization
        // index in the same transaction as its metadata. A future rule must also
        // require request.time to precede the indexed expiry.
        const activeSessionExpiries={};
        for(const row of outcome.rows){
          if(typeof row.id==='string'&&SID.test(row.id)&&row.revokedAt===null&&Number.isSafeInteger(row.expiresAt)&&row.expiresAt>0){
            activeSessionExpiries[row.id]=row.expiresAt;
          }
        }
        tx.set(ref,{schema:2,rows:outcome.rows,activeSessionExpiries});
      }
      return outcome.result;
    });
  }};
}
module.exports={createSessionManager,firestoreStore,metadataOf,TTL_MS,TOUCH_MS,MAX_ACTIVE};
