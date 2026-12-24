import http from 'node:http'; import crypto from 'node:crypto';
const BASE='http://localhost:3027'; const MK=process.env.KEY;
let fail=0; const check=(n,c,e='')=>{console.log(`${c?'PASS':'FAIL'}  ${n} ${String(e).slice(0,140)}`); if(!c)fail++;};
const call=async(m,p,b,h)=>{const r=await fetch(BASE+p,{method:m,headers:h||{'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});return{s:r.status,hd:r.headers,j:await r.json().catch(()=>({}))};};
const MH={'Content-Type':'application/json','x-api-key':MK};
// validation
let r=await call('POST','/api/orders',{amount:10,callbackUrl:'notaurl'},MH);
check('bad callbackUrl 400', r.s===400, JSON.stringify(r.j));
r=await call('POST','/api/orders',{amount:99999999},MH);
check('huge amount 400', r.s===400);
// v1 header
r=await call('POST','/api/v1/orders',{amount:10},MH);
check('v1 header + order', r.s===201 && r.hd.get('x-api-version')==='1', 'ver='+r.hd.get('x-api-version'));
// order for PSP flow
r=await call('POST','/api/orders',{amount:250},MH); const oid=r.j.order.orderId;
await call('POST','/api/webhook/sms',{from:'SBI',text:`Rs.250 credited UPI/612345678901/T/${oid}`},MH);
// PSP galat secret
r=await call('POST','/api/psp/webhook',{orderId:oid,utr:'612345678901',amount:250},{'Content-Type':'application/json','x-psp-secret':'wrong'});
check('PSP wrong secret 401', r.s===401);
// PSP amount mismatch
r=await call('POST','/api/psp/webhook',{orderId:oid,utr:'612345678901',amount:999},{'Content-Type':'application/json','x-psp-secret':'test-psp-secret-for-local-check'});
check('PSP amount mismatch 400', r.s===400, JSON.stringify(r.j));
// PSP sahi
r=await call('POST','/api/psp/webhook',{orderId:oid,utr:'612345678901',amount:250},{'Content-Type':'application/json','x-psp-secret':'test-psp-secret-for-local-check'});
check('PSP confirm SUCCESS', r.j.txStatus==='SUCCESS' && r.j.bankConfirmed===true, JSON.stringify(r.j));
// webhook test endpoint -> local listener
let hit=null;
const listener=http.createServer((req,res)=>{let b='';req.on('data',c=>b+=c);req.on('end',()=>{ hit={sig:req.headers['x-gateway-signature'],body:b}; res.writeHead(200);res.end('ok'); });});
await new Promise(r2=>listener.listen(3028,r2));
r=await call('POST','/api/webhook/test',{url:'http://localhost:3028/hook'},MH);
check('webhook test delivered', r.j.delivered===true, JSON.stringify(r.j));
await new Promise(r2=>setTimeout(r2,300));
check('webhook test signature valid', hit && hit.sig?.startsWith('sha256=') && JSON.parse(hit.body).event==='test.ping', hit?.body?.slice(0,120));
listener.close();
// docs + pay page features
let docs=await (await fetch(BASE+'/docs')).text();
check('docs endpoint table+HMAC+PSP', docs.includes('Poore Endpoints') && docs.includes('payment.confirmed') && docs.includes('PSP'));
let pay=await (await fetch(BASE+'/pay/'+oid)).text();
check('pay page UPI app buttons', pay.includes('appGpay') && pay.includes('Google Pay') && pay.includes('spin'));
console.log(fail===0?'\nALL PASS':`\n${fail} FAIL`); process.exit(fail?1:0);
