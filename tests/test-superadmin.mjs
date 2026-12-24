const BASE='http://localhost:3023'; const MK=process.env.KEY;
let fail=0; const check=(n,c,e='')=>{console.log(`${c?'PASS':'FAIL'}  ${n} ${String(e).slice(0,150)}`); if(!c)fail++;};
const call=async(m,p,b,h)=>{const r=await fetch(BASE+p,{method:m,headers:h||{'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});return{s:r.status,j:await r.json().catch(()=>({}))};};
const MH={'Content-Type':'application/json','x-api-key':MK};
// merchant commission 2%+2
let r=await call('POST','/api/partners',{name:'Comm Store',email:'comm@test.com',password:'commpass1',upiId:'comm@okaxis',commissionPercent:2,fixedFee:2},MH);
const mid=r.j.partner.id, PK=r.j.partner.apiKey, PH={'Content-Type':'application/json','x-api-key':PK};
r=await call('POST','/api/orders',{amount:1000},PH); const oid=r.j.order.orderId;
await call('POST','/api/webhook/sms',{from:'SBI',text:`Rs.1,000 credited UPI/612345678901/Test/${oid}`},MH);
// commission report
r=await call('GET','/api/reports/commission',null,MH);
const row=r.j.rows.find(x=>x.partnerId===mid);
check('commission report fees 22 volume 1000', row && row.fees===22 && row.volume===1000, JSON.stringify(row));
let csv=await (await fetch(BASE+'/api/reports/commission.csv',{headers:MH})).text();
check('commission CSV', csv.includes('partnerId') && csv.includes(mid));
// recon CSV
csv=await (await fetch(BASE+'/api/reconciliation.csv',{headers:MH})).text();
check('recon CSV unconfirmed NO', csv.includes(oid) && csv.includes('NO'), csv.slice(0,120));
// admin partner PUT: psp + colors + logo + kyc
const PNG='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
r=await call('PUT','/api/partners/'+mid,{pspProvider:'HDFC PG',pspMode:'test',primaryColor:'#0ea5e9',brandName:'CommBrand',logoImage:PNG,pan:'ABCDE1234F',kycStatus:'verified',plan:'monthly',planPrice:499},MH);
check('admin ne psp/colors/logo/kyc/plan lagaya', r.j.partner?.pspProvider==='HDFC PG' && r.j.partner?.primaryColor==='#0ea5e9' && r.j.partner?.hasLogo===true && r.j.partner?.kycStatus==='verified' && r.j.partner?.plan==='monthly', JSON.stringify(r.j.partner).slice(0,200));
// config branding: brand + color + logo from order config? logo via settings of merchant - pay config logoImage field
let cfg=await (await fetch(BASE+'/api/config?orderId='+oid)).json();
check('pay config brand/color/logo', cfg.brandName==='CommBrand' && cfg.primaryColor==='#0ea5e9' && !!cfg.logoImage, JSON.stringify(cfg).slice(0,160));
// secret regenerate
let before=await (await fetch(BASE+'/api/api-keys',{headers:PH})).json();
r=await call('PUT','/api/partners/'+mid,{apiSecret:'regenerate'},MH);
check('secret regenerate response me', !!r.j.partner?.apiSecret && r.j.partner.apiSecret!==before.apiSecret);
let after=await (await fetch(BASE+'/api/api-keys',{headers:PH})).json();
check('merchant ko nayi secret dikhi', after.apiSecret===r.j.partner.apiSecret);
// rejected option
r=await call('PUT','/api/partners/'+mid,{status:'rejected'},MH);
check('status rejected set hua', r.j.partner?.status==='rejected');
r=await call('POST','/api/orders',{amount:5},PH);
check('rejected merchant order blocked 401', r.s===401, 'status='+r.s);
// platform stats saare fields
r=await call('GET','/api/platform/stats',null,MH);
check('platform stats sab fields', ['merchantsTotal','merchantsActive','merchantsSuspended','transactionsTotal','successful','pending','failed','collectedToday','collectedMonth','volume','gatewayRevenue','commission','unsettled'].every(k=>k in r.j), Object.keys(r.j).join(','));
console.log(fail===0?'\nALL PASS':`\n${fail} FAIL`); process.exit(fail?1:0);
