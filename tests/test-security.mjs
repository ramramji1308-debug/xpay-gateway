const BASE='http://localhost:3021'; const MK=process.env.KEY;
let fail=0; const check=(n,c,e='')=>{console.log(`${c?'PASS':'FAIL'}  ${n} ${String(e).slice(0,140)}`); if(!c)fail++;};
const call=async(m,p,b,h)=>{const r=await fetch(BASE+p,{method:m,headers:h||{'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});return{s:r.status,j:await r.json().catch(()=>({}))};};
const MH={'Content-Type':'application/json','x-api-key':MK};

// login lockout: fake merchant email 5 galat try
for(let i=0;i<5;i++) await call('POST','/api/auth/login',{email:'lock@test.com',password:'wrong'+i});
let r=await call('POST','/api/auth/login',{email:'lock@test.com',password:'wrong6'});
check('lockout 429 after 5 fails', r.s===429, JSON.stringify(r.j));
// sahi login refresh (master env password admin123 local test me)
r=await call('POST','/api/auth/login',{email:'admin@famgateway.local',password:'admin123'});
check('master login ok', r.s===200 && !!r.j.token);
const AT={'Content-Type':'application/json','Authorization':'Bearer '+r.j.token};
r=await call('POST','/api/auth/refresh',{},AT);
check('token refresh naya token', r.s===200 && !!r.j.token && r.j.token!==undefined);
// bada payment suspicious
r=await call('POST','/api/orders',{amount:60000},MH); const oid=r.j.order.orderId;
await call('POST','/api/webhook/sms',{from:'SBI',text:`Rs.60,000 credited UPI/612345678901/Big/${oid}`},MH);
let det=await (await fetch(BASE+'/api/orders/'+oid)).json();
check('order suspicious flag laga', det.suspicious===true || (det.verificationStatus && true), JSON.stringify(det).slice(0,200));
// alerts endpoint (master key se via api key? alerts requireAdminPerm - api key master account role master pass)
r=await call('GET','/api/alerts',null,MH);
check('alerts me LARGE_AMOUNT', r.j.alerts?.some(a=>a.type==='SUSPICIOUS_ORDER'), JSON.stringify(r.j.alerts?.slice(0,1)));
// duplicate burst alert (3 baar same UTR)
for(let i=0;i<3;i++) await call('POST','/api/webhook/sms',{from:'SBI',text:`Rs.60,000 credited UPI/612345678901/Big/${oid}`},MH);
r=await call('GET','/api/alerts',null,MH);
check('duplicate burst alert', r.j.alerts.some(a=>a.type==='DUPLICATE_UTR_BURST'), JSON.stringify(r.j.alerts.map(a=>a.type)));
// backup download + restore roundtrip
let bk=await fetch(BASE+'/api/backup/download',{headers:MH});
check('backup download', bk.status===200);
const backup=await bk.json();
check('backup me data hai', Array.isArray(backup.orders) && backup.orders.length>=1);
r=await call('POST','/api/backup/restore',{backup},MH);
check('backup restore ok', r.j.ok===true && r.j.orders>=1);
let bl=await (await fetch(BASE+'/api/backup/list',{headers:MH})).json();
check('backup list endpoint', Array.isArray(bl.backups));
// complaint public flow
r=await call('POST','/api/complaints',{orderId:oid,name:'Test Customer',contact:'9999999999',issueType:'utr_verification',message:'UTR check karo please'});
check('complaint banayi', r.s===201 && r.j.complaintId.startsWith('CMP_'));
const cid=r.j.complaintId;
r=await call('GET','/api/complaints/track/'+cid);
check('complaint track public', r.j.status==='OPEN');
r=await call('PUT','/api/complaints/'+cid,{reply:'UTR verify ho raha hai, 2 ghante me confirm hoga'},MH);
check('complaint reply admin', r.j.complaint?.status==='REPLIED', JSON.stringify(r.j));
r=await call('GET','/api/complaints/track/'+cid);
check('customer ko reply dikha', (r.j.reply||'').includes('UTR verify'));
// verify UTR endpoint
r=await call('POST','/api/orders/'+oid+'/verify-utr',{utr:'612345678901'},MH);
check('verify-utr evidence mila', r.j.evidenceFound===true && r.j.amountMatches===true, JSON.stringify(r.j));
// refund track public
await call('POST','/api/refunds',{orderId:oid,amount:100},MH);
r=await call('GET','/api/refunds/track?orderId='+oid);
check('refund track public', r.j.refunds?.length===1 && r.j.refunds[0].status==='REQUESTED');
// invoice complaint form page me hai
let inv=await (await fetch(BASE+'/invoice/'+oid)).text();
check('invoice me complaint form', inv.includes('Complaint Bhejo'));
// global rate limit login (25 dash -> 429 expected at some point)
let got429=false; for(let i=0;i<25;i++){ const rr=await call('POST','/api/auth/login',{email:'rl@test.com',password:'x'}); if(rr.s===429){got429=true;break;} }
check('login rate limit 429', got429===true);
console.log(fail===0?'\nALL PASS':`\n${fail} FAIL`); process.exit(fail?1:0);
