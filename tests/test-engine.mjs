const BASE='http://localhost:3026'; const MK=process.env.KEY;
let fail=0; const check=(n,c,e='')=>{console.log(`${c?'PASS':'FAIL'}  ${n} ${String(e).slice(0,150)}`); if(!c)fail++;};
const call=async(m,p,b,h)=>{const r=await fetch(BASE+p,{method:m,headers:h||{'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});return{s:r.status,j:await r.json().catch(()=>({}))};};
const MH={'Content-Type':'application/json','x-api-key':MK};
// 1 create -> PENDING/CREATED
let r=await call('POST','/api/orders',{amount:100},MH); const oid=r.j.order.orderId;
check('CREATED->PENDING', r.j.order.txStatus==='PENDING' && r.j.order.verificationStatus==='CREATED', JSON.stringify(r.j.order).slice(0,120));
// 2 strong evidence (UTR + orderId note) -> EVIDENCE_RECEIVED
r=await call('POST','/api/webhook/sms',{from:'HDFCBK',text:`Rs.100 credited UPI/612345678901/Test/${oid}`},MH);
check('strong match EVIDENCE_RECEIVED', r.j.matched===true);
let det=await (await fetch(BASE+'/api/orders/'+oid)).json();
check('txStatus EVIDENCE_RECEIVED strong', det.txStatus==='EVIDENCE_RECEIVED' && det.verificationStatus==='EVIDENCE_MATCHED', det.txStatus+'/'+det.evidenceStrength);
// 3 bank confirm -> SUCCESS
r=await call('POST','/api/orders/'+oid+'/confirm-bank',{utr:'612345678901'},MH);
check('confirm SUCCESS', r.j.verificationStatus==='BANK_CONFIRMED');
det=await (await fetch(BASE+'/api/orders/'+oid)).json();
check('txStatus SUCCESS', det.txStatus==='SUCCESS');
// 4 weak evidence (no UTR, no orderId) -> MANUAL_REVIEW
r=await call('POST','/api/orders',{amount:77},MH); const oid2=r.j.order.orderId;
r=await call('POST','/api/webhook/sms',{from:'HDFCBK',text:'Rs.77 received from Someone'},MH);
check('weak match bhi PAID hua', r.j.matched===true && r.j.orderId===oid2, JSON.stringify(r.j).slice(0,120));
det=await (await fetch(BASE+'/api/orders/'+oid2)).json();
check('weak = MANUAL_REVIEW', det.txStatus==='MANUAL_REVIEW' && det.evidenceStrength==='WEAK', det.txStatus+'/'+det.evidenceStrength);
// 5 purana timestamp (order se 1 ghanta pehle) -> match NAHI
r=await call('POST','/api/orders',{amount:88},MH); const oid3=r.j.order.orderId;
const oldTs=Date.now()-3600*1000;
r=await call('POST','/api/webhook/sms',{from:'HDFCBK',text:`Rs.88 credited UPI/612345678902/Old/${oid3}`,timestamp:oldTs},MH);
check('purana evidence match nahi', r.j.matched===false, JSON.stringify(r.j).slice(0,140));
// 6 cancel -> FAILED
r=await call('POST','/api/orders',{amount:9},MH); const oid4=r.j.order.orderId;
await call('POST','/api/orders/'+oid4+'/cancel',{});
det=await (await fetch(BASE+'/api/orders/'+oid4)).json();
check('cancel txStatus FAILED', det.txStatus==='FAILED', det.txStatus);
// 7 refund full -> REFUNDED, partial -> wapas
r=await call('POST','/api/refunds',{orderId:oid,amount:40},MH); const rid=r.j.refund.id;
det=await (await fetch(BASE+'/api/orders/'+oid)).json();
check('refund pending txStatus', det.txStatus==='REFUND_PENDING', det.txStatus);
await call('PUT','/api/refunds/'+rid,{status:'APPROVED'},MH);
det=await (await fetch(BASE+'/api/orders/'+oid)).json();
check('partial refund wapas SUCCESS', det.txStatus==='SUCCESS' && det.refundedAmount===40, det.txStatus);
// 8 duplicate same credit phir -> matched false duplicate, ledger ek hi CREDIT
r=await call('POST','/api/webhook/sms',{from:'HDFCBK',text:`Rs.100 credited UPI/612345678901/Test/${oid}`},MH);
check('duplicate blocked', r.j.duplicate===true);
let ledAll=await (await fetch(BASE+'/api/ledger',{headers:MH})).json();
const credits=ledAll.entries.filter(e=>e.orderId===oid&&e.type==='CREDIT').length;
check('ledger ek hi CREDIT entry', credits===1, 'credits='+credits);
console.log(fail===0?'\nALL PASS':`\n${fail} FAIL`); process.exit(fail?1:0);
