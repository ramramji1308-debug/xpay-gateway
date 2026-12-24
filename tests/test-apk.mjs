const BASE='http://localhost:3025'; const MK=process.env.KEY;
let fail=0; const check=(n,c,e='')=>{console.log(`${c?'PASS':'FAIL'}  ${n} ${String(e).slice(0,140)}`); if(!c)fail++;};
const call=async(m,p,b,h)=>{const r=await fetch(BASE+p,{method:m,headers:h||{'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});return{s:r.status,j:await r.json().catch(()=>({}))};};
const MH={'Content-Type':'application/json','x-api-key':MK};
// device register + device token email account (APK flow simulate)
let r=await call('POST','/api/partners',{name:'Apk Store',email:'apk@test.com',password:'apkpass123',upiId:'apk@okaxis'},MH);
const PK=r.j.partner.apiKey, PH={'Content-Type':'application/json','x-api-key':PK};
r=await call('POST','/api/devices/register',{deviceName:'Apk Phone'},PH);
check('device register', r.s===201 && !!r.j.deviceToken);
const DT=r.j.deviceToken, DID=r.j.deviceId;
const DH={'Content-Type':'application/json','x-device-token':DT};
// email account device token se connect (APK wala flow)
r=await call('POST','/api/email-accounts',{user:'apkstore@gmail.com',appPassword:'fake-app-pass-1234',syncSpam:true},DH);
check('email connect via device token', r.s===201 && r.j.account.syncSpam===true, JSON.stringify(r.j).slice(0,150));
const EID=r.j.account.id;
r=await call('GET','/api/email-accounts',null,DH);
check('email status list via device', r.j.accounts?.length===1 && r.j.accounts[0].user==='apkstore@gmail.com');
r=await call('PUT','/api/email-accounts/'+EID,{syncSpam:false},DH);
check('spam toggle off via device', r.j.account?.syncSpam===false);
// SMS timestamp: purana timestamp bhejo, transaction me wahi date aana chahiye
r=await call('POST','/api/orders',{amount:150},PH); const oid=r.j.order.orderId;
const ts=Date.now()-3600*1000;
r=await call('POST','/api/webhook/sms',{from:'HDFCBK',text:`Rs.150 credited UPI/612345678901/Test/${oid}`,timestamp:ts},DH);
check('device token se SMS webhook', r.j.matched===true && r.j.orderId===oid);
check('timestamp preserve hua', r.j.transaction?.receivedAt===new Date(ts).toISOString(), r.j.transaction?.receivedAt);
// OTP SMS server par bhi ignore (APK filter + server)
r=await call('POST','/api/webhook/sms',{from:'VM-OTP',text:'Your OTP is 123456. Do not share.'},DH);
check('OTP sms matched false', r.j.matched===false && !r.j.transaction);
// health via device token
let h=await fetch(BASE+'/health',{headers:DH}); check('health ok', h.status===200);
// disconnect email
r=await call('DELETE','/api/email-accounts/'+EID,null,DH);
check('email disconnect', r.j.disconnected===EID);
console.log(fail===0?'\nALL PASS':`\n${fail} FAIL`); process.exit(fail?1:0);
