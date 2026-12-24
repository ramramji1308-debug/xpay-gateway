const BASE='http://localhost:3024'; const MK=process.env.KEY;
let fail=0; const check=(n,c,e='')=>{console.log(`${c?'PASS':'FAIL'}  ${n} ${String(e).slice(0,150)}`); if(!c)fail++;};
const call=async(m,p,b,h)=>{const r=await fetch(BASE+p,{method:m,headers:h||{'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});return{s:r.status,j:await r.json().catch(()=>({}))};};
const MH={'Content-Type':'application/json','x-api-key':MK};
let r=await call('POST','/api/partners',{name:'Merch Two',email:'m2@test.com',password:'m2pass123',upiId:'m2@okaxis'},MH);
const PK=r.j.partner.apiKey, PH={'Content-Type':'application/json','x-api-key':PK};
// per-order expiry 30
r=await call('POST','/api/orders',{amount:200,expiryMinutes:30},PH);
const mins=Math.round((new Date(r.j.order.expiresAt)-new Date(r.j.order.createdAt))/60000);
check('custom expiry 30min', mins===30 && r.j.order.expiryMinutes===30, 'mins='+mins);
const oid=r.j.order.orderId;
await call('POST','/api/webhook/sms',{from:'SBI',text:`Rs.200 credited UPI/612345678901/Test/${oid}`},MH);
// balance fields: paid 200, settlement pending 100 banake available check
let bal=await (await fetch(BASE+'/api/balance',{headers:PH})).json();
check('balance total=available=200', bal.balance===200 && bal.availableBalance===200, JSON.stringify(bal));
await call('POST','/api/settlements',{partnerId:r.j.order?.partnerId||'',amount:100},MH).catch(()=>{});
let list=await (await fetch(BASE+'/api/partners',{headers:MH})).json();
const mid=list.partners.find(p=>p.email==='m2@test.com').id;
await call('POST','/api/settlements',{partnerId:mid,amount:80},MH);
bal=await (await fetch(BASE+'/api/balance',{headers:PH})).json();
check('available = 200-80 pending = 120', bal.availableBalance===120 && bal.pendingSettlements===80, JSON.stringify(bal));
// regenerate credentials: purani key band, nayi chale
r=await call('POST','/api/api-keys/regenerate-credentials',{},PH);
check('regenerate nayi keys', r.s===200 && !!r.j.apiKey && r.j.apiKey!==PK);
const NK=r.j.apiKey, NH={'Content-Type':'application/json','x-api-key':NK};
r=await call('POST','/api/orders',{amount:5},PH);
check('purani key band 401', r.s===401);
r=await call('POST','/api/orders',{amount:5},NH);
check('nayi key chali', r.s===201);
// notify prefs + business profile settings
r=await call('PUT','/api/settings',{businessName:'Merch Two Pvt Ltd',legalName:'Merch Two Pvt Ltd',notifyPrefs:{telegram:true,email:false,sms:false}},NH);
check('business+legal+notify prefs save', r.j.settings?.businessName==='Merch Two Pvt Ltd' && r.j.settings?.legalName==='Merch Two Pvt Ltd' && r.j.settings?.notifyPrefs?.email===false && r.j.settings?.notifyPrefs?.sms===false, JSON.stringify(r.j.settings).slice(0,200));
// merchant page features present
let mp=await (await fetch(BASE+'/merchant')).text();
check('merchant page: Available+Expiry+Sandbox+Regen+Notify', mp.includes('Available Balance') && mp.includes('mExpiry') && mp.includes('sandboxSimulate') && mp.includes('regenCredsBtn') && mp.includes('npTelegram'));
console.log(fail===0?'\nALL PASS':`\n${fail} FAIL`); process.exit(fail?1:0);
