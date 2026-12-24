const BASE='http://localhost:3022'; const MK=process.env.KEY;
let fail=0; const check=(n,c,e='')=>{console.log(`${c?'PASS':'FAIL'}  ${n} ${String(e).slice(0,150)}`); if(!c)fail++;};
const call=async(m,p,b,h)=>{const r=await fetch(BASE+p,{method:m,headers:h||{'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});return{s:r.status,j:await r.json().catch(()=>({}))};};
const MH={'Content-Type':'application/json','x-api-key':MK};
// master ke 2 UPI accounts set karo (routing)
let r=await call('PUT','/api/settings',{upiId:'primary@okaxis',upiAccounts:[{label:'HDFC',upiId:'hdfc@okhdfcbank',active:true},{label:'SBI',upiId:'sbi@sbi',active:true}]},MH);
check('upiAccounts save', r.s===200 && r.j.settings.upiAccounts.length===2, JSON.stringify(r.j.settings?.upiAccounts));
const accs=r.j.settings.upiAccounts;
// pehla order -> kisi ek account par (least used, tie = pehla)
import crypto from 'node:crypto';
r=await call('POST','/api/orders',{amount:10},MH);
const pa1=new URLSearchParams(r.j.order.upiLink.split('?')[1]).get('pa');
check('order1 routed account par', ['hdfc@okhdfcbank','sbi@sbi'].includes(pa1), pa1+' acct='+r.j.order.upiAccountId);
// dusra order -> dusre account par jana chahiye (least used)
r=await call('POST','/api/orders',{amount:20},MH);
const pa2=new URLSearchParams(r.j.order.upiLink.split('?')[1]).get('pa');
check('order2 dusre account par (round robin)', pa2!==pa1, pa1+' -> '+pa2);
// explicit upiAccountId
const target=accs.find(a=>a.upiId!==pa2);
r=await call('POST','/api/orders',{amount:30,upiAccountId:target.id},MH);
const pa3=new URLSearchParams(r.j.order.upiLink.split('?')[1]).get('pa');
check('explicit upiAccountId respected', pa3===target.upiId, pa3);
// config per order sahi UPI dikhaye
let cfg=await (await fetch(BASE+'/api/config?orderId='+r.j.order.orderId)).json();
check('config order wali UPI', cfg.upiId===target.upiId, JSON.stringify(cfg.upiId));
// analytics per account
let an=await (await fetch(BASE+'/api/analytics/upi-accounts',{headers:MH})).json();
check('routing analytics counts', an.accounts.length===2 && an.accounts.some(a=>a.ordersToday>=1), JSON.stringify(an.accounts));
// telegram daily summary endpoint (bina token keys ke bhi counts sahi)
r=await call('POST','/api/telegram/daily-summary',{},MH);
check('daily summary counts', r.j.ok===true && r.j.master.totalOrders===3, JSON.stringify(r.j.master));
// telegram bot webhook /today (merchant chat set karke)
r=await call('POST','/api/partners',{name:'Tg Store',email:'tg@test.com',password:'tgpass123',upiId:'tg@okaxis'},MH);
const tgid=r.j.partner.id; const TPK=r.j.partner.apiKey;
const TPH={'Content-Type':'application/json','x-api-key':TPK};
await call('PUT','/api/settings',{telegramChatId:'555001'},TPH);
r=await call('POST','/api/telegram/webhook',{message:{chat:{id:555001},text:'/balance'}});
check('telegram bot /balance handled', r.j.handled===true, JSON.stringify(r.j));
r=await call('POST','/api/telegram/webhook',{message:{chat:{id:999999},text:'/balance'}});
check('unknown chat ignored', r.j.ignored==='unknown chat' || r.j.ignored===true, JSON.stringify(r.j));
// footer/welcome settings + config
await call('PUT','/api/settings',{welcomeText:'Swagat hai!',footerText:'Help: support@test'},MH);
let r2=await call('POST','/api/orders',{amount:5},MH);
cfg=await (await fetch(BASE+'/api/config?orderId='+r2.j.order.orderId)).json();
check('config welcome/footer', cfg.welcomeText==='Swagat hai!' && cfg.footerText==='Help: support@test', JSON.stringify(cfg).slice(0,160));
console.log(fail===0?'\nALL PASS':`\n${fail} FAIL`); process.exit(fail?1:0);
