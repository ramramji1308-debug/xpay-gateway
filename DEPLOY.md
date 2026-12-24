# FREE Hosting par LIVE karo (Render) — 2 minute

GitHub par code pehle se hai: https://github.com/ramramji1308-debug/famapp-gateway
Repo me `render.yaml` ready hai, isliye hosting account ke alawa kuch banana nahi hai.

## Steps

1. **Render account banao (free)** — https://dashboard.render.com/register
   "Sign in with GitHub" wala button dabao (wahi GitHub account jo repo ka owner hai).
2. **Blueprint deploy:** https://dashboard.render.com/blueprint/new
   → apna `famapp-gateway` repo select karo → **Connect** → **Deploy Blueprint**.
   (`render.yaml` khud build/start commands aur env vars utha lega.)
3. **Deploy ke time 2 cheezein mango:**
   - `ADMIN_PASSWORD` — apna strong password dalo (admin panel login ke liye).
   - Baaki `API_KEY` / `AUTH_SECRET` auto-generate ho jayenge. Deploy ke baad
     Dashboard → Environment me jaake **Actions → Copy** nahi hota; key dekhne ke liye
     Environment page par value dikhegi. `UPI_ID` me apna asal UPI id dal do.
4. **Live URL milega:** `https://famapp-gateway.onrender.com` — ye free wala address hai.
   - Admin panel: `https://famapp-gateway.onrender.com/admin`
   - Docs: `https://famapp-gateway.onrender.com/docs`
   - Health check: `https://famapp-gateway.onrender.com/health`
5. **APKs me yahi URL dalo:** Admin APK me `https://famapp-gateway.onrender.com`,
   Capture APK me wahi URL + apni API key.

## Dhyaan do (free tier ki limits)

- **Sleep:** 15 minute band rehne par service so jati hai; pehla request ~1 minute leta hai (jagta hai). Aane-jane me thoda slow lagega, band nahi hoga.
- **Data:** free tier ka disk temporary hota hai — redeploy/restart par `data/db.json` reset ho sakta hai (purane orders/partners ja sakte hain). Demo/test ke liye theek hai; paiso wala asli use shuru karne se pehle paid disk ya alag database lagana hoga.
- **Gmail poller:** chaho to Dashboard → Environment me `GMAIL_USER` + `GMAIL_APP_PASSWORD` dal do (restart hoga, log milega).

## Free custom domain chahiye to

`onrender.com` wala address free hi hai aur chalega. Apna naam wala free subdomain chahiye to:
- **DuckDNS** (duckdns.org) — free `tumhara-naam.duckdns.org` milta hai, Render custom domain me CNAME jodna hota hai.
- Paid domain (₹500/year se) kabhi bhi baad me jod sakte ho — app me koi change nahi chahiye, sirf DNS CNAME badlega.
