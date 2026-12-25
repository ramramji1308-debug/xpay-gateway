# XPAY — Installation Instructions

## Option A: Local / koi bhi Node host (sabse quick)

```bash
git clone https://github.com/ramramji1308-debug/xpay-gateway.git
cd xpay-gateway
npm install
cp .env.example .env     # API_KEY, ADMIN_PASSWORD, UPI_ID, ENCRYPTION_KEY bharo
PORT=3000 npm start
```

- Admin panel: http://localhost:3000/admin (login: ADMIN_EMAIL / ADMIN_PASSWORD)
- Merchant panel: http://localhost:3000/merchant
- API docs: http://localhost:3000/docs
- Demo/test page: http://localhost:3000/demo

> Is environment me `PORT` pehle se set ho sakta hai — upar ki tarah `PORT=3000` aage likhna safe hai.

## Option B: Render (free hosting, GitHub se)

1. https://dashboard.render.com/blueprint/new → repo `xpay-gateway` connect karo → Deploy
   (`render.yaml` blueprint build/start/env khud set karta hai)
2. Deploy ke time `ADMIN_PASSWORD` dalo; baad me Environment me `UPI_ID`, `ENCRYPTION_KEY` set karo
3. Live URL: `https://xpay-gateway.onrender.com` — wahi Admin/Capture APK me dalna hai

Detail: `DEPLOY.md`

## Option C: VPS + Docker (production)

```bash
docker compose up -d --build
```

Nginx, domain aur HTTPS ke steps: `DEPLOY-VPS.md`

## Pehla setup (5 minute)

1. `/admin` login karo — default master login `Jaat` / `Jaat@1307` (env `ADMIN_PASSWORD` set karte hi wahi password chalega; panel ke Admin Account card se bhi badal sakte ho)
2. **QR/UPI Settings** me apna asal UPI ID dal ke Save karo (sample `yourname@fam` par paise nahi aayenge)
3. **Partners** se pehla merchant banao — uski API key copy karke rakho
4. Merchant panel me usi email se login karke dekho (`/merchant`)
5. **Capture APK** phone me install karo → Server URL + API Key dalo → Save → Test SMS bhejo → log me OK aana chahiye
6. SMS permission + Notification Access do, Device Register karo (token save hota hai, API key app se hat jati hai)

## Folders

```
src/            backend (Express): server, parser, email poller, store, auth, notify, callback, aiParser
public/         admin.html (super admin), merchant.html, pay.html (checkout), invoice.html, docs.html, demo.html
android-capture Capture APK (Android Studio project) — SMS + notification evidence
android-admin   Admin APK (WebView panel)
database/       schema.sql + migrations/ (PostgreSQL target)
scripts/        migrate-to-postgres.mjs (JSON -> Postgres SQL generator)
tests/          integration test scripts (README dekho)
data/           runtime DB (auto-banta hai, gitignore me hai)
backups         data/backups/ me auto-backup JSON files
```

Security notes: `SECURITY.md` · Architecture: `ARCHITECTURE.md` · API: `/docs` ya `docs/API.md`
