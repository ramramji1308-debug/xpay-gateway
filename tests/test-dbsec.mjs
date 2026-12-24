import fs from 'node:fs';
const BASE='http://localhost:3029'; const MK=process.env.KEY;
let fail=0; const check=(n,c,e='')=>{console.log(`${c?'PASS':'FAIL'}  ${n} ${String(e).slice(0,140)}`); if(!c)fail++;};
const call=async(m,p,b,h)=>{const r=await fetch(BASE+p,{method:m,headers:h||{'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});return{s:r.status,j:await r.json().catch(()=>({}))};};
const MH={'Content-Type':'application/json','x-api-key':MK};
// partner banao (apiSecret auto-generate hoga)
let r=await call('POST','/api/partners',{name:'Sec Store',email:'sec@test.com',password:'secpass123',upiId:'sec@okaxis'},MH);
check('partner bana consent ke saath', r.s===201 && r.j.partner.consent?.termsAcceptedAt, JSON.stringify(r.j.partner?.consent));
const PK=r.j.partner.apiKey, PSEC=r.j.partner.apiSecret, PH={'Content-Type':'application/json','x-api-key':PK};
// db.json file me secret plaintext NAHI hona chahiye (ENCRYPTION_KEY on hai is test me)
await new Promise(r2=>setTimeout(r2,300));
const raw=fs.readFileSync('data/db.json','utf8');
check('db.json me apiSecret encrypted hai', !raw.includes(PSEC) && raw.includes('enc:v1:'), raw.includes(PSEC)?'PLAINTEXT MILE GAYA':'ok');
// lekin API se secret sahi milta hai (decrypt transparent)
let keys=await (await fetch(BASE+'/api/api-keys',{headers:PH})).json();
check('api-keys decrypt karke sahi secret', keys.apiSecret===PSEC && keys.apiKey===PK);
// order abhi bhi chalta hai (encrypted store ke bawajood)
r=await call('POST','/api/orders',{amount:25},PH);
check('encrypted store par order banta hai', r.s===201);
// email account password bhi encrypted
r=await call('POST','/api/email-accounts',{user:'secmerch@gmail.com',appPassword:'super-secret-app-pass'},PH);
await new Promise(r2=>setTimeout(r2,300));
const raw2=fs.readFileSync('data/db.json','utf8');
check('email password encrypted file me', !raw2.includes('super-secret-app-pass'));
// prune: purani log entry daal ke prune-now
r=await call('POST','/api/auth/login',{email:'sec@test.com',password:'secpass123'}); // login history entry banegi (aaj ki)
let hist=await (await fetch(BASE+'/api/auth/login-history',{headers:PH})).json();
check('login history me entry', hist.history?.length>=1);
r=await call('POST','/api/admin/prune-now',{},MH);
check('prune endpoint ok retention', r.j.ok===true && r.j.retentionDays===90, JSON.stringify(r.j));
// consent settings update
r=await call('PUT','/api/settings',{consent:{smsEvidence:true,notificationEvidence:false,emailSync:true}},PH);
check('consent update save', r.j.settings?.consent?.notificationEvidence===false, JSON.stringify(r.j.settings?.consent));
console.log(fail===0?'\nALL PASS':`\n${fail} FAIL`); process.exit(fail?1:0);
