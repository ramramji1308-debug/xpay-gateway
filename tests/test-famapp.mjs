import http from 'node:http';
import crypto from 'node:crypto';

const BASE = 'http://localhost:3011';
const KEY = process.env.KEY;
let failures = 0;
const check = (name, cond, extra='') => { console.log(`${cond?'PASS':'FAIL'}  ${name} ${extra}`); if(!cond) failures++; };

// merchant callback listener
let callbackHit = null;
const listener = http.createServer((req,res)=>{
  let body=''; req.on('data',c=>body+=c); req.on('end',()=>{
    const sig = crypto.createHmac('sha256', KEY).update(body).digest('hex');
    callbackHit = { sigOk: req.headers['x-gateway-signature'] === 'sha256='+sig, body: JSON.parse(body||'{}') };
    res.writeHead(200); res.end('ok');
  });
});
await new Promise(r=>listener.listen(3012,r));

const H = {'Content-Type':'application/json','x-api-key':KEY};
const post = async (p,b,headers=H)=>{ const r=await fetch(BASE+p,{method:'POST',headers,body:JSON.stringify(b)}); return {s:r.status, j: await r.json().catch(()=>({}))}; };

// 1. create order with merchantOrderId + callbackUrl
let r = await post('/api/orders',{amount:250, merchantOrderId:'SHOP_1001', callbackUrl:'http://localhost:3012/callback'});
check('create order', r.s===201 && r.j.order.orderId.startsWith('FAM_') && r.j.payUrl?.startsWith('/pay/'), JSON.stringify(r.j.order?.upiLink||''));
const oid = r.j.order.orderId, amt = r.j.order.amount;

// 2. idempotency
r = await post('/api/orders',{amount:250, merchantOrderId:'SHOP_1001'});
check('idempotent merchantOrderId', r.s===200 && r.j.order.orderId===oid);

// 3. QR endpoint
let qr = await fetch(`${BASE}/api/orders/${oid}/qr.png`);
check('QR png', qr.status===200 && (qr.headers.get('content-type')||'').includes('png'));

// 4. GPay notification (credit)
r = await post('/api/webhook/notification',{title:'Google Pay', text:`You received ₹${amt} from Priya Sharma`, packageName:'com.google.android.apps.nbu.paisa'});
check('GPay notification matches', r.j.matched===true && r.j.orderId===oid, JSON.stringify(r.j));

// 5. status PAID
r = await post('/api/orders/'+oid+'/cancel',{}); // should fail already paid
let st = await (await fetch(`${BASE}/api/orders/${oid}`)).json();
check('status PAID', st.status==='PAID' && st.paid===true);

// 6. callback arrives with valid HMAC
await new Promise(r2=>setTimeout(r2,800));
check('merchant callback + HMAC', callbackHit?.sigOk===true && callbackHit.body.merchantOrderId==='SHOP_1001' && callbackHit.body.event==='payment.paid', JSON.stringify(callbackHit?.body));

// 7. Bank SMS credit matches a new order (12-digit UPI ref = UTR)
r = await post('/api/orders',{amount:99});
const oid2 = r.j.order.orderId, amt2 = r.j.order.amount;
const utr = '512345678901';
r = await post('/api/webhook/sms',{from:'HDFCBK', text:`Rs.${amt2.toFixed(2)} credited to A/c XX4521. UPI/${utr}/Amit Verma/HDFC/Resp. Bal Rs.5,000`});
check('bank SMS matches', r.j.matched===true && r.j.orderId===oid2, JSON.stringify(r.j));

// 8. duplicate same SMS again -> no double match
r = await post('/api/webhook/sms',{from:'HDFCBK', text:`Rs.${amt2.toFixed(2)} credited to A/c XX4521. UPI/${utr}/Amit Verma/HDFC/`});
check('duplicate UTR ignored', r.j.duplicate===true || r.j.matched===false, JSON.stringify(r.j));

// 9. debit SMS ignored
r = await post('/api/webhook/sms',{from:'HDFCBK', text:`Rs.500.00 debited from A/c XX4521 to someone. UPI/512345678902/Test`});
check('debit SMS ignored', r.j.matched===false);

// 10. PhonePe notification + stats + pay page + config
r = await post('/api/orders',{amount:10});
const oid3=r.j.order.orderId, amt3=r.j.order.amount;
r = await post('/api/webhook/notification',{title:'PhonePe', text:`Received Rs.${amt3.toFixed(2)} from Shop User via UPI`, packageName:'com.phonepe.app'});
check('PhonePe notification matches', r.j.matched===true && r.j.orderId===oid3);
let stats = await (await fetch(`${BASE}/api/stats`,{headers:H})).json();
check('stats paidCount=3', stats.paidCount===3, JSON.stringify(stats));
let pay = await fetch(`${BASE}/pay/${oid3}`);
check('hosted pay page 200', pay.status===200);
let cfg = await (await fetch(`${BASE}/api/config`)).json();
check('public config', cfg.ok===true && !!cfg.upiId);

listener.close();
console.log(failures===0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures?1:0);
