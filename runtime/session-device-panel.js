'use strict';
// Session UI client. No legacy localStorage identity, session presence records or mock data.
// The host must provide getIdToken() from a genuine authenticated session.
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.BatcoSessionClient=factory()})(typeof globalThis==='object'?globalThis:this,()=>{
 const idPattern=/^[a-f0-9]{64}$/;
 const failure=code=>Object.assign(Error(code),{code});
 function createSessionClient({getIdToken,fetchImpl,endpoint='/api/account-sessions'}){
  if(typeof getIdToken!=='function'||typeof fetchImpl!=='function'||endpoint!=='/api/account-sessions')throw failure('SESSION_CONFIG_REQUIRED');
  async function request(action,target){
   const token=await getIdToken();
   if(typeof token!=='string'||!token)throw failure('SESSION_INVALID');
   const body={action};
   if(action==='revoke-other'){
    if(typeof target!=='string'||!idPattern.test(target))throw failure('INVALID_REQUEST');
    body.target=target;
   }
   const res=await fetchImpl(endpoint,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','Authorization':'Bearer '+token},body:JSON.stringify(body)});
   let result;
   try{result=await res.json()}catch{throw failure('SESSION_SERVICE_UNAVAILABLE')}
   if(!res.ok)throw failure(res.status===401?'SESSION_INVALID':res.status===429?'RATE_LIMITED':res.status===409?'CURRENT_SESSION_PROTECTED':'SESSION_SERVICE_UNAVAILABLE');
   if(!result||!Object.prototype.hasOwnProperty.call(result,'data'))throw failure('SESSION_SERVICE_UNAVAILABLE');
   return result.data;
  }
  async function list(){
   const rows=await request('list');
   if(!Array.isArray(rows)||rows.length>30||rows.some(r=>!r||typeof r.id!=='string'||!idPattern.test(r.id)||typeof r.isCurrent!=='boolean'||r.status!=='active')||rows.filter(r=>r.isCurrent).length!==1||new Set(rows.map(r=>r.id)).size!==rows.length)throw failure('SESSION_SERVICE_UNAVAILABLE');
   return rows;
  }
  return {list,heartbeat:()=>request('heartbeat'),logout:()=>request('logout'),
   revokeOther:async target=>{const rows=await list();const row=rows.find(r=>r.id===target);if(!row)throw failure('SESSION_NOT_FOUND');if(row.isCurrent)throw failure('CURRENT_SESSION_PROTECTED');return request('revoke-other',target)},
   revokeAllOthers:()=>request('revoke-others')};
 }
 function mountSessionPanel({container,client,onInvalidSession,confirmAction}){
  if(!container?.ownerDocument||!client||typeof confirmAction!=='function'||typeof onInvalidSession!=='function')throw failure('SESSION_CONFIG_REQUIRED');
  const d=container.ownerDocument;let disposed=false,busy=false,rows=[];
  const el=(tag,text,cls)=>{const node=d.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node};
  const panel=el('section',undefined,'batco-session-panel');panel.dir='rtl';panel.setAttribute('aria-label','إدارة الجلسات والأجهزة');
  panel.style.cssText='max-width:640px;margin:auto;padding:16px;font-family:inherit;color:inherit';
  const heading=el('h2','إدارة الجلسات والأجهزة');const desc=el('p','راجع الأجهزة المسجلة في حسابك. الموقع تقريبي وقد يختلف بسبب الشبكة أو VPN.');
  const status=el('p','');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const list=el('div');const controls=el('div');controls.style.cssText='display:flex;gap:10px;flex-wrap:wrap;margin-top:12px';
  const button=(text,action)=>{const b=el('button',text);b.type='button';b.style.cssText='padding:12px 16px;border:1px solid #d1d5db;border-radius:10px;background:transparent;color:inherit;font:inherit;cursor:pointer';b.addEventListener('click',action);return b};
  const refresh=button('تحديث',()=>run(()=>client.list()));const all=button('تسجيل الخروج من الأجهزة الأخرى',()=>{if(confirmAction('سيتم إنهاء الجلسات الأخرى مع إبقاء هذا الجهاز. هل تريد المتابعة؟'))run(async()=>{await client.revokeAllOthers();return client.list()})});
  controls.append(refresh,all);panel.append(heading,desc,status,list,controls);container.replaceChildren(panel);
  const date=value=>{try{return Number.isFinite(value)?new Intl.DateTimeFormat('ar-SA',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Riyadh'}).format(new Date(value)):'غير متوفر'}catch{return 'غير متوفر'}};
  const label=value=>typeof value==='string'&&value.trim()?value.slice(0,100):'غير متوفر';
  function render(){
   list.replaceChildren();all.disabled=busy||!rows.some(r=>!r.isCurrent);refresh.disabled=busy;
   for(const row of rows){
    const item=el('article');item.style.cssText='border:1px solid #d1d5db;border-radius:12px;padding:14px;margin:10px 0';
    const device=row.device||{},loc=device.location||{};
    item.append(el('strong',label(device.os)+' · '+label(device.browser)));
    item.append(el('p',row.isCurrent?'جهازك الحالي':'جلسة مسجلة'));
    item.append(el('p','الموقع التقريبي: '+([loc.city,loc.country].filter(x=>typeof x==='string'&&x.trim()).map(label).join('، ')||'غير متوفر')));
    item.append(el('p','تسجيل الدخول: '+date(row.createdAt)),el('p','آخر نشاط: '+date(row.lastSeenAt)));
    if(!row.isCurrent){const b=button('تسجيل خروج الجهاز',()=>{if(confirmAction('هل تريد إنهاء جلسة هذا الجهاز؟'))run(async()=>{await client.revokeOther(row.id);return client.list()})});b.disabled=busy;item.append(b)}
    list.append(item);
   }
  }
  async function run(op){
   if(disposed||busy)return;
   busy=true;status.textContent='جاري التحقق…';render();
   try{const next=await op();if(disposed)return;rows=next;status.textContent=rows.length?'عدد الجلسات: '+rows.length:'لا توجد جلسات';}
   catch(e){if(disposed)return;rows=[];status.textContent=e?.code==='SESSION_INVALID'?'انتهت صلاحية الجلسة. سجّل الدخول مجددًا.':e?.code==='RATE_LIMITED'?'تجاوزت حد الطلبات. حاول لاحقًا.':'تعذر التحقق من الجلسات. لم يتم تأكيد أي تغيير.';if(e?.code==='SESSION_INVALID')onInvalidSession();}
   finally{busy=false;if(!disposed)render()}
  }
  render();run(()=>client.list());
  return ()=>{disposed=true;container.replaceChildren()};
 }
 return {createSessionClient,mountSessionPanel};
});
