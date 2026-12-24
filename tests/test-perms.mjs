const BASE='http://localhost:3017'; const MK=process.env.KEY;
let fail=0; const check=(n,c,e='')=>{console.log(`${c?'PASS':'FAIL'}  ${n} ${String(e).slice(0,120)}`); if(!c)fail++;};
const call=async(m,p,b,h)=>{const r=await fetch(BASE+p,{method:m,headers:h,body:b?JSON.stringify(b):undefined});return{s:r.status,j:await r.json().catch(()=>({}))};};
const MH={'Content-Type':'application/json','x-api-key':MK};
let r=await call('POST','/api/partners',{name:'Perm Test',email:'perm@test.com',password:'perm1234',upiId:'perm@test',permissions:{createOrder:true,qrUpload:false,settings:true,devices:false,refunds:false,apiKeys:false,tickets:true}},MH);
check('partner banaya perms ke saath', r.s===201 && r.j.partner.permissions.qrUpload===false && r.j.partner.permissions.createOrder===true, JSON.stringify(r.j.partner?.permissions));
const PK=r.j.partner.apiKey, PH={'Content-Type':'application/json','x-api-key':PK};
// create order allowed
r=await call('POST','/api/orders',{amount:10},PH); check('createOrder allowed', r.s===201);
// settings allowed but qrUpload blocked
r=await call('PUT','/api/settings',{upiId:'perm2@test',qrImage:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='},PH);
check('qrUpload blocked 403', r.s===403, JSON.stringify(r.j));
r=await call('PUT','/api/settings',{upiId:'perm2@test'},PH); check('settings (bina QR) allowed', r.s===200);
// devices blocked
r=await call('POST','/api/devices/register',{deviceName:'X'},PH); check('devices permission blocked', r.s===403);
// refunds blocked
r=await call('POST','/api/refunds',{orderId:'XPAY_XXXXXXXX',amount:1},PH); check('refunds permission blocked (403 pehle, 404 nahi)', r.s===403, JSON.stringify(r.j));
// api keys masked
r=await call('GET','/api/api-keys',null,PH); check('apiKeys masked', r.j.apiKey==='••••••••');
// edit permissions: master refunds on karo -> ab refund route 404 (order nahi) matlab permission pass
let list=await (await fetch(BASE+'/api/partners',{headers:MH})).json();
const pid=list.partners.find(p=>p.email==='perm@test.com').id;
r=await call('PUT','/api/partners/'+pid,{permissions:{refunds:true,devices:true,apiKeys:true}},MH);
check('master perms update', r.s===200 && r.j.partner.permissions.refunds===true && r.j.partner.permissions.createOrder===true);
r=await call('GET','/api/api-keys',null,PH); check('apiKeys ab dikhega', r.j.apiKey===PK);
// me settings permissions
r=await call('GET','/api/auth/me',null,PH); check('me permissions aata hai', r.j.settings.permissions.refunds===true);
// createOrder band karo master -> merchant order fail
r=await call('PUT','/api/partners/'+pid,{permissions:{createOrder:false}},MH);
r=await call('POST','/api/orders',{amount:5},PH); check('createOrder band = 403', r.s===403);
console.log(fail===0?'\nALL PASS':`\n${fail} FAIL`); process.exit(fail?1:0);
