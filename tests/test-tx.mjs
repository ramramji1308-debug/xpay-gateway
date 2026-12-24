const BASE='http://localhost:3019'; const MK=process.env.KEY;
let fail=0; const check=(n,c,e='')=>{console.log(`${c?'PASS':'FAIL'}  ${n} ${String(e).slice(0,140)}`); if(!c)fail++;};
const call=async(m,p,b,h)=>{const r=await fetch(BASE+p,{method:m,headers:h||{'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});return{s:r.status,j:await r.json().catch(()=>({}))};};
const MH={'Content-Type':'application/json','x-api-key':MK};
let r=await call('POST','/api/orders',{amount:500,merchantOrderId:'SHOP_77'},MH); const oid=r.j.order.orderId;
await call('POST','/api/webhook/sms',{from:'SBI',text:`Rs.500 credited UPI/612345678901/Test/${oid}`},MH);
await call('POST','/api/orders',{amount:60},MH);
// stats naye fields
let st=await (await fetch(BASE+'/api/stats',{headers:MH})).json();
check('stats totalTx/monthly/failed/rate', st.totalTransactions===2 && st.collectedMonth===500 && st.failedCount===0 && st.successRate===50, JSON.stringify(st));
// order detail fields
let det=await (await fetch(BASE+'/api/orders/'+oid)).json();
check('detail utr+method+merchant+fee', det.utr==='612345678901' && det.paymentMethod==='UPI' && det.partnerId && det.merchantOrderId==='SHOP_77' && det.feeCharged===0, JSON.stringify(det).slice(0,200));
// filters
let f=await (await fetch(BASE+'/api/orders?search=SHOP_77',{headers:MH})).json();
check('filter search merchantOrder', f.orders.length===1 && f.orders[0].orderId===oid);
f=await (await fetch(BASE+'/api/orders?minAmount=100',{headers:MH})).json();
check('filter minAmount', f.orders.length===1 && f.orders[0].amount===500);
f=await (await fetch(BASE+'/api/orders?maxAmount=100',{headers:MH})).json();
check('filter maxAmount', f.orders.length===1 && f.orders[0].amount===60);
const today=new Date().toISOString().slice(0,10);
f=await (await fetch(BASE+'/api/orders?from='+today+'&to='+today,{headers:MH})).json();
check('filter date aaj', f.orders.length===2);
f=await (await fetch(BASE+'/api/orders?from=2020-01-01&to=2020-01-02',{headers:MH})).json();
check('filter purani date khali', f.orders.length===0);
f=await (await fetch(BASE+'/api/transactions?search=612345678901',{headers:MH})).json();
check('tx filter UTR search', f.transactions.length===1);
let csv=await (await fetch(BASE+'/api/transactions.csv?minAmount=100',{headers:MH})).text();
check('CSV filtered amount', csv.includes('500') && !csv.includes('\nTX_'));
console.log(fail===0?'\nALL PASS':`\n${fail} FAIL`); process.exit(fail?1:0);
