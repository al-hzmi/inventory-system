'use strict';

// Integration factory, intentionally not a public route until trusted login and rules are ready.
// A caller must supply a server-verified session manager and a durable ingress rate limiter.
const SESSION_ID=/^[0-9a-f]{64}$/;
const ACTIONS=new Set(['list','heartbeat','revoke-other','revoke-others','logout']);
const AUTH_ERRORS=new Set(['SESSION_TOKEN_REQUIRED','SESSION_REVOKED_OR_EXPIRED','INVALID_UID','auth/id-token-expired','auth/id-token-revoked','auth/invalid-id-token','auth/user-disabled','auth/user-not-found','auth/argument-error']);
const HEADERS={'Cache-Control':'private, no-store, max-age=0','Content-Type':'application/json; charset=utf-8','X-Content-Type-Options':'nosniff'};
const error=(status,code)=>({status,headers:{...HEADERS},body:{error:code}});
const success=data=>({status:200,headers:{...HEADERS},body:{data}});
function bearer(headers){
  const h=headers?.authorization;
  if(typeof h!=='string'||h.length>16400)return null;
  // The Admin SDK performs cryptographic validation; the local Auth emulator
  // emits an empty signature. Never configure an emulator host in production.
  const m=h.match(/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*)$/);
  return m?.[1]||null;
}
function parsePayload(body){
  if(typeof body==='string'){
    if(body.length>2048)return null;
    try{body=JSON.parse(body)}catch{return null}
  }
  if(!body||typeof body!=='object'||Array.isArray(body))return null;
  const keys=Object.keys(body);
  if(!ACTIONS.has(body.action))return null;
  if(body.action==='revoke-other'){
    if(keys.length!==2||!keys.includes('target')||typeof body.target!=='string'||!SESSION_ID.test(body.target))return null;
  }else if(keys.length!==1)return null;
  return body;
}
function createSessionTransport({manager,allowRequest,origin}){
  if(!manager||typeof allowRequest!=='function'||typeof origin!=='string'||!/^https:\/\/[^/]+$/.test(origin))throw Error('SESSION_TRANSPORT_CONFIG_REQUIRED');
  for(const fn of ['list','heartbeat','revokeOther','revokeAllOthers','revokeSelf','assertActive']){
    if(typeof manager[fn]!=='function')throw Error('SESSION_TRANSPORT_CONFIG_REQUIRED');
  }
  return async function handle(req){
    if(req?.method!=='POST')return error(405,'METHOD_NOT_ALLOWED');
    const headers=req.headers||{};
    if(headers.origin!==origin)return error(403,'ORIGIN_NOT_ALLOWED');
    if(typeof headers['content-type']!=='string'||!/^application\/json(?:\s*;|$)/i.test(headers['content-type']))return error(415,'JSON_REQUIRED');
    if(Number(headers['content-length'])>2048)return error(413,'PAYLOAD_TOO_LARGE');
    const token=bearer(headers);
    if(!token)return error(401,'SESSION_TOKEN_REQUIRED');
    const p=parsePayload(req.body);
    if(!p)return error(400,'INVALID_REQUEST');
    try{
      // Must be backed by a durable limiter, not memory in a serverless instance.
      // The ingress adapter provides a trusted context. Do not derive authority from request body.
      if(await allowRequest(req)!==true)return error(429,'RATE_LIMITED');
      let data;
      switch(p.action){
        case 'list':data=await manager.list(token);break;
        case 'heartbeat':data=await manager.heartbeat(token);break;
        case 'revoke-other':data=await manager.revokeOther(token,p.target);break;
        case 'revoke-others':data=await manager.revokeAllOthers(token);break;
        case 'logout':data=await manager.revokeSelf(token);break;
      }
      return success(data);
    }catch(e){
      const code=e?.code;
      if(AUTH_ERRORS.has(code))return error(401,'SESSION_INVALID');
      if(code==='CURRENT_SESSION_PROTECTED')return error(409,'CURRENT_SESSION_PROTECTED');
      if(code==='SESSION_NOT_FOUND')return error(404,'SESSION_NOT_FOUND');
      if(code==='INVALID_SESSION')return error(400,'INVALID_REQUEST');
      // Do not leak internal stack traces, tokens, private metadata or account existence.
      return error(503,'SESSION_SERVICE_UNAVAILABLE');
    }
  };
}
// All protected backend operations must call this with a verified bearer token.
// A check followed by a separate mutation is not atomic: sensitive writes also need a
// session check in the same server-side transaction; direct Firestore clients require equivalent rules.
async function requireActiveSession(manager,headers){
  const token=bearer(headers);
  if(!token){const e=Error('SESSION_TOKEN_REQUIRED');e.code='SESSION_TOKEN_REQUIRED';throw e}
  return manager.assertActive(token);
}
module.exports={createSessionTransport,requireActiveSession};
