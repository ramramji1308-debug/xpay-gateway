const BASE='http://localhost:3016';
const MK=process.env.KEY;
let fail=0; const check=(n,c,e='')=>{console.log(`${c?'PASS':'FAIL'}  ${n} ${String(e).slice(0,160)}`); if(!c)fail++;};
const call=async(m,p,b,h)=>{const r=await fetch(BASE+p,{method:m,headers:h||{'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});return{s:r.status,j:await r.json().catch(()=>({}))};};
const MH={'Content-Type':'application/json','x-api-key':MK};
const J=(h)=>h;

// merchant register (pending)
let r=await call('POST','/api/merchants/register',{name:'Gupta Kirana',email:'gupta@shop.com',password:'gupta123',upiId:'gupta@okaxis'});
check('merchant register pending', r.s===201 && r.j.status==='pending', JSON.stringify(r.j));
const mid=r.j.merchantId;

// pending merchant login blocked
r=await call('POST','/api/auth/login',{email:'gupta@shop.com',password:'gupta123'});
check('pending merchant login blocked', r.s===401);

// master list + approve with commission/limits
let list=await (await fetch(BASE+'/api/partners',{headers:MH})).json();
const merch=list.partners.find(p=>p.id===mid);
check('master sees pending merchant', !!merch);
r=await call('PUT','/api/partners/'+mid,{status:'active',commissionPercent:2,fixedFee:1,dailyLimit:100000,brandName:'Gupta Store',primaryColor:'#0ea5e9',allowedIps:''},MH);
check('approve + commission set', r.s===200 && r.j.partner.status==='active' && r.j.partner.commissionPercent===2);
const PK=merch.apiKey, PH={'Content-Type':'application/json','x-api-key':PK};

// merchant login + own keys
r=await call('POST','/api/auth/login',{email:'gupta@shop.com',password:'gupta123'});
check('approved merchant login', r.s===200 && r.j.account.role==='partner');
const MT={'Content-Type':'application/json','Authorization':'Bearer '+r.j.token};
let keys=await (await fetch(BASE+'/api/api-keys',{headers:PH})).json();
check('merchant apni api keys dekh sakta', keys.apiKey===PK && !!keys.apiSecret);

// limits: dailyLimit 100000 fine; chhota test: order banao, SMS match, ledger+fee
r=await call('POST','/api/orders',{amount:1000,merchantOrderId:'ORD1'},PH);
check('merchant order banaya', r.s===201, JSON.stringify(r.j).slice(0,120));
const oid=r.j.order.orderId;
r=await call('POST','/api/webhook/sms',{from:'SBI',text:'Rs.1,000 credited UPI/612345678901/Gupta/ORD'},MH);
check('SMS match PAID', r.j.matched===true && r.j.orderId===oid);

// ledger: CREDIT 1000, FEE -21 (2% of 1000=20 +1)
let led=await (await fetch(BASE+'/api/ledger',{headers:PH})).json();
const credit=led.entries.find(e=>e.type==='CREDIT'&&e.orderId===oid);
const fee=led.entries.find(e=>e.type==='FEE'&&e.orderId===oid);
check('ledger CREDIT 1000 + FEE -21', credit?.amount===1000 && fee?.amount===-21, JSON.stringify(led.entries.slice(0,3)));
let bal=await (await fetch(BASE+'/api/balance',{headers:PH})).json();
check('merchant balance 979', bal.balance===979, JSON.stringify(bal));

// evidence
let ev=await (await fetch(BASE+'/api/evidence',{headers:PH})).json();
check('evidence MATCHED recorded', ev.evidence.some(e=>e.status==='MATCHED'&&e.orderId===oid), JSON.stringify(ev.evidence.slice(0,2)));

// settlement 979 -> settled, dusra settlement fail (available 0)
r=await call('POST','/api/settlements',{partnerId:mid},MH);
check('settlement banaya 979', r.s===201 && r.j.settlement.amount===979, JSON.stringify(r.j));
const sid=r.j.settlement.id;
r=await call('PUT','/api/settlements/'+sid,{status:'SETTLED'},MH);
check('settlement SETTLED', r.j.settlement?.status==='SETTLED');
r=await call('POST','/api/settlements',{partnerId:mid,amount:100},MH);
check('zyada settlement blocked', r.s===400);

// refund flow
r=await call('POST','/api/refunds',{orderId:oid,amount:200,reason:'test'},PH);
check('refund requested', r.s===201 && r.j.refund.status==='REQUESTED');
const rid=r.j.refund.id;
r=await call('PUT','/api/refunds/'+rid,{status:'APPROVED'},MH);
check('refund approved', r.j.refund?.status==='APPROVED');
bal=await (await fetch(BASE+'/api/balance',{headers:PH})).json();
check('balance refund ke baad 779', bal.balance===779, JSON.stringify(bal));

// platform stats
let ps=await (await fetch(BASE+'/api/platform/stats',{headers:MH})).json();
check('platform stats volume+revenue', ps.ok && ps.volume===1000 && ps.gatewayRevenue===21, JSON.stringify(ps));

// devices
r=await call('POST','/api/devices/register',{deviceName:'Gupta Phone'},PH);
check('device register', r.s===201 && !!r.j.deviceToken);
const DT=r.j.deviceToken, DID=r.j.deviceId;
r=await call('POST','/api/devices/'+DID+'/sync',{smsProcessed:5,notificationsProcessed:3,emailsProcessed:2,matched:1,duplicates:0,errors:0},{'Content-Type':'application/json','x-device-token':DT});
check('device sync via token', r.s===200 && r.j.device?.smsProcessed===5, JSON.stringify(r.j).slice(0,150));
r=await call('POST','/api/devices/'+DID+'/revoke',{},PH);
check('device revoke', r.j.revoked===true);

// bank confirm
r=await call('POST','/api/orders/'+oid+'/confirm-bank',{utr:'612345678901'},MH);
check('bank confirmed', r.j.bankConfirmed===true && r.j.verificationStatus==='BANK_CONFIRMED');

// CSV
let csv=await fetch(BASE+'/api/transactions.csv',{headers:PH});
let csvText=await csv.text();
check('transactions CSV', csv.status===200 && csvText.includes('txId,amount') && csvText.includes('1000'));

// tickets
r=await call('POST','/api/tickets',{subject:'Help',message:'QR nahi dikh raha'},MT);
check('ticket banaya', r.s===201);
r=await call('PUT','/api/tickets/'+r.j.ticket.id,{reply:'Ho jayega, check karo',status:'REPLIED'},MH);
check('ticket reply master', r.j.ticket?.status==='REPLIED');

// 2FA setup/enable/login-gate
r=await call('POST','/api/auth/2fa/setup',{},PH);
check('2fa setup secret', r.s===200 && !!r.j.secret);
const secret=r.j.secret;
// code generate karo (server jaisa totp) - node crypto se yahi algorithm
const {createHmac}=await import('node:crypto');
function totp(sec){const B32='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let bits=0,val=0;const bytes=[];for(const ch of sec.replace(/=+$/,'').toUpperCase()){const i=B32.indexOf(ch);val=(val<<5)|i;bits+=5;if(bits>=8){bytes.push((val>>>(bits-8))&255);bits-=8;}}const buf=Buffer.alloc(8);buf.writeBigUInt64BE(BigInt(Math.floor(Date.now()/1000/30)));const h=createHmac('sha1',Buffer.from(bytes)).update(buf).digest();const o=h[19]&15;const c=((h[o]&127)<<24)|((h[o+1]&255)<<16)|((h[o+2]&255)<<8)|(h[o+3]&255);return String(c%1000000).padStart(6,'0');}
r=await call('POST','/api/auth/2fa/enable',{code:totp(secret)},PH);
check('2fa enable', r.j.enabled===true, JSON.stringify(r.j));
r=await call('POST','/api/auth/login',{email:'gupta@shop.com',password:'gupta123'});
check('login ab 2fa mangega', r.j.requiresTotp===true && !!r.j.tempToken);
r=await call('POST','/api/auth/2fa/verify',{tempToken:r.j.tempToken,code:totp(secret)});
check('2fa verify login', r.s===200 && !!r.j.token);

// api logs + audit logs
let al=await (await fetch(BASE+'/api/audit-logs',{headers:MH})).json();
check('audit logs hai', al.logs.length>0 && al.logs.some(l=>l.action.includes('MERCHANT')));
let apl=await (await fetch(BASE+'/api/api-logs',{headers:PH})).json();
check('api logs merchant scoped', apl.logs.length>0 && apl.logs.every(l=>!l.partnerId||l.partnerId===mid||l.partnerId==='master'), JSON.stringify(apl.logs.slice(0,2)));

// merchant isolation: merchant platform stats nahi dekh sakta
r=await call('GET','/api/platform/stats',null,PH);
check('merchant platform stats blocked 403', r.s===403);

// sandbox simulate apne order par
r=await call('POST','/api/orders',{amount:55},PH);
const oid2=r.j.order.orderId;
r=await call('POST','/api/test/simulate-credit',{orderId:oid2},PH);
check('sandbox simulate PAID', r.j.matched===true && r.j.orderId===oid2, JSON.stringify(r.j).slice(0,150));

// pay page branding config
let cfg=await (await fetch(BASE+'/api/config?orderId='+oid)).json();
check('pay config branding color', cfg.primaryColor==='#0ea5e9' && cfg.brandName==='Gupta Store', JSON.stringify(cfg));

console.log(fail===0?'\nALL PASS':`\n${fail} FAILURES`); process.exit(fail?1:0);
