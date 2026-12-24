const BASE='http://localhost:3013';
const MASTER_KEY=process.env.KEY;
let fail=0; const check=(n,c,e='')=>{console.log(`${c?'PASS':'FAIL'}  ${n} ${e}`); if(!c)fail++;};
const post=async(p,b,h={'Content-Type':'application/json'})=>{const r=await fetch(BASE+p,{method:'POST',headers:h,body:JSON.stringify(b)});return{s:r.status,j:await r.json().catch(()=>({}))};};
const MH={'Content-Type':'application/json','x-api-key':MASTER_KEY};

// 1 master email login
let r=await post('/api/auth/login',{email:'admin@famgateway.local',password:'admin123'});
check('master email login', r.s===200 && !!r.j.token && r.j.account.role==='master');
const MT={'Content-Type':'application/json','Authorization':'Bearer '+r.j.token};

// 2 partner create (master token)
r=await post('/api/partners',{name:'Sharma Store',email:'sharma@shop.com',password:'partner123',upiId:'sharma@okaxis'},MT);
check('partner create + apiKey', r.s===201 && !!r.j.partner.apiKey && r.j.partner.id.startsWith('PAR_'));
const partner=r.j.partner, PK=partner.apiKey;
const PH={'Content-Type':'application/json','x-api-key':PK};

// 3 partner login wrong/right
r=await post('/api/auth/login',{email:'sharma@shop.com',password:'wrong'});
check('partner wrong password blocked', r.s===401);
r=await post('/api/auth/login',{email:'sharma@shop.com',password:'partner123'});
check('partner email login', r.s===200 && r.j.account.role==='partner');

// 4 partner order -> UPI link me partner ki UPI ID
r=await post('/api/orders',{amount:500},PH);
check('partner order UPI=partner', r.s===201 && decodeURIComponent(r.j.order.upiLink).includes('pa=sharma@okaxis'), decodeURIComponent(r.j.order.upiLink||''));
const oidP=r.j.order.orderId;

// 5 master order -> master UPI (env yourname@fam), dono alag
r=await post('/api/orders',{amount:700},MH);
check('master order UPI alag', r.s===201 && decodeURIComponent(r.j.order.upiLink).includes('yourname@fam'));
const oidM=r.j.order.orderId;

// 6 data isolation: partner list me sirf apna, stats bhi
let list=await (await fetch(BASE+'/api/orders',{headers:PH})).json();
check('partner list isolated (1 order)', list.orders.length===1 && list.orders[0].orderId===oidP);
let stats=await (await fetch(BASE+'/api/stats',{headers:PH})).json();
check('partner stats isolated', stats.pendingCount===1, JSON.stringify(stats));
let mstats=await (await fetch(BASE+'/api/stats',{headers:MH})).json();
check('master sees 2 pending', mstats.pendingCount>=2);

// 7 pay config order-wise partner ki UPI
let cfg=await (await fetch(BASE+'/api/config?orderId='+oidP)).json();
check('config per-order partner UPI', cfg.upiId==='sharma@okaxis', JSON.stringify(cfg));

// 8 partner settings change (UPI badlo) - master nahi badal sakta partner ka? master PUT apna hi badlega
r=await fetch(BASE+'/api/settings',{method:'PUT',headers:PH,body:JSON.stringify({upiId:'sharma@ybl',businessName:'Sharma Kirana'})});
let j=await r.json();
check('partner UPI change', r.status===200 && j.settings.upiId==='sharma@ybl');
r=await post('/api/orders',{amount:60},PH);
check('naya order naye UPI par', decodeURIComponent(r.j.order.upiLink).includes('pa=sharma@ybl'));

// 9 partner master-only API nahi chala sakta
r=await post('/api/partners',{name:'X',email:'x@x.com',password:'x123456'},PH);
check('partner partner-create blocked 403', r.s===403);

// 10 payment partner order ko PAID kare (SMS webhook master key se)
r=await post('/api/webhook/sms',{from:'HDFCBK',text:`Rs.500.00 credited to A/c XX1. UPI/612345678901/Rahul/HDFC`},MH);
check('SMS se partner order PAID', r.j.matched===true && r.j.orderId===oidP, JSON.stringify(r.j).slice(0,200));
let pstats=await (await fetch(BASE+'/api/stats',{headers:PH})).json();
check('partner stats paid=1 collected 500', pstats.paidCount===1 && pstats.totalCollected===500, JSON.stringify(pstats));

// 11 regenerate key purani invalid
let rr=await post(`/api/partners/${partner.id}/regenerate-key`,{},MT);
check('regenerate key', rr.s===200 && rr.j.apiKey && rr.j.apiKey!==PK);
r=await post('/api/orders',{amount:5},PH);
check('purani key band', r.s===401);

console.log(fail===0?'\nALL PASS':`\n${fail} FAILURES`); process.exit(fail?1:0);
