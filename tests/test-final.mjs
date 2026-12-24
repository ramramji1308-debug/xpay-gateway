const BASE='http://localhost:3018'; const MK=process.env.KEY;
let fail=0; const check=(n,c,e='')=>{console.log(`${c?'PASS':'FAIL'}  ${n} ${String(e).slice(0,130)}`); if(!c)fail++;};
const call=async(m,p,b,h)=>{const r=await fetch(BASE+p,{method:m,headers:h||{'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});return{s:r.status,j:await r.json().catch(()=>({}))};};
const MH={'Content-Type':'application/json','x-api-key':MK};
// analytics + invoice data
let r=await call('POST','/api/orders',{amount:300},MH); const oid=r.j.order.orderId;
await call('POST','/api/webhook/sms',{from:'SBI',text:`Rs.300 credited UPI/612345678901/Test/${oid}`},MH);
let an=await (await fetch(BASE+'/api/analytics/daily?days=7',{headers:MH})).json();
check('analytics daily aaj 300', an.ok && an.days[6].amount===300 && an.successRate===100, JSON.stringify(an.days?.[6]));
let inv=await fetch(BASE+'/invoice/'+oid); check('invoice page 200', inv.status===200 && (await inv.text()).includes('XPAY Invoice'));
// v1 alias
r=await call('POST','/api/v1/orders',{amount:10},MH); check('api v1 alias order', r.s===201);
// change password master (phir wapas? test ke liye badal ke purana restore - hash override laga rahega, theek hai local test)
r=await call('POST','/api/auth/change-password',{currentPassword:'admin123',newPassword:'newpass99'},MH);
check('master password change', r.j.ok===true, JSON.stringify(r.j));
r=await call('POST','/api/auth/login',{email:'admin@famgateway.local',password:'admin123'});
check('purana password band', r.s===401);
// login history (master naye password se)
r=await call('POST','/api/auth/login',{email:'admin@famgateway.local',password:'newpass99'});
check('naya password login', r.s===200);
let hist=await (await fetch(BASE+'/api/auth/login-history',{headers:MH})).json();
check('login history hai', hist.history?.length>=2);
// email account CRUD (fake creds, poller alag cycle me chalega - yahan sirf CRUD)
r=await call('POST','/api/email-accounts',{user:'testmerch@gmail.com',appPassword:'fake-app-pass',syncSpam:true},MH);
check('email account connect', r.s===201 && r.j.account.syncSpam===true && !r.j.account.appPassword);
const eid=r.j.account.id;
r=await call('PUT','/api/email-accounts/'+eid,{syncSpam:false},MH);
check('email spam toggle off', r.j.account?.syncSpam===false);
r=await call('DELETE','/api/email-accounts/'+eid,null,MH);
check('email disconnect', r.j.disconnected===eid);
// refund single status
r=await call('POST','/api/refunds',{orderId:oid,amount:50},MH); const rid=r.j.refund.id;
r=await call('GET','/api/refunds/'+rid,null,MH); check('refund status GET', r.j.refund?.status==='REQUESTED');
// merchant panel page
let mp=await fetch(BASE+'/merchant'); check('merchant panel page', mp.status===200 && (await mp.text()).includes('Merchant Login'));
console.log(fail===0?'\nALL PASS':`\n${fail} FAIL`); process.exit(fail?1:0);
