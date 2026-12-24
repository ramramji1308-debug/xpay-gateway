# XPAY Tests

Har test script ek **chalte hue server** ke against HTTP calls karta hai (koi fake/mock server nahi — asli API, asli DB file).

## Kaise chalao

```bash
# 1) Server chalao (test ke liye alag port + test DB)
cp .env.example .env   # API_KEY bhari hui honi chahiye
PORT=3025 node src/server.js &

# 2) Test chalao (env var KEY me wahi API_KEY)
KEY=$(grep '^API_KEY=' .env | cut -d= -f2) node tests/test-apk.mjs

# 3) Khatam karke test DB hata do
rm -rf data/
```

Har script apna `BASE` port andar hardcode rakhta hai (3013–3029) — PORT usi hisaab se set karo jo script me hai. Kuch scripts extra env mangte hain (script ke upar comment dekho), jaise:
- `test-dbsec.mjs` — server `ENCRYPTION_KEY=…` ke saath chala hona chahiye
- `test-security.mjs` — `SUSPICIOUS_AMOUNT=50000` ke saath

## Scripts

| Script | Kya verify karta hai |
|---|---|
| `test-famapp` (original flows) | order, webhook, PAID, cancel |
| `test-partners.mjs` | multi-tenant isolation, per-partner UPI, login |
| `test-enterprise.mjs` | ledger/fee, settlements, refunds, devices, 2FA, cascade |
| `test-perms.mjs` | merchant permissions enforcement (403s) |
| `test-tx.mjs` | stats fields, filters (search/date/amount), CSV |
| `test-superadmin.mjs` | commission report, recon CSV, PSP/colors/logo fields, secret regen |
| `test-merchant2.mjs` | available balance, custom expiry, credential regen, notify prefs |
| `test-security.mjs` | lockout, suspicious alerts, backup/restore, complaints, verify-UTR, rate limit |
| `test-engine.mjs` | txStatus lifecycle, weak evidence → MANUAL_REVIEW, time-window, duplicate guard |
| `test-api.mjs` | validation, /api/v1 header, PSP webhook, webhook test + HMAC |
| `test-routing.mjs` | multiple UPI routing, telegram daily summary + bot commands |
| `test-final.mjs` | analytics, invoice, password change, login history, email accounts CRUD |
| `test-dbsec.mjs` | encryption at rest (file me plaintext nahi), retention prune, consent |
| `test-apk.mjs` | device token flow: email connect, SMS timestamp, OTP ignore |

## Notes

- Tests ek dusre se independent hain; har test fresh `data/` folder ke saath chalao.
- Koi test fake transaction data nahi banata jo production me ghuse — sab kuch test DB (`data/db.json`) me rehta hai aur `rm -rf data/` se saaf ho jata hai.
- Sandbox/simulate features (`/api/test/simulate-credit`) sirf test ke liye hain aur evidence me `source: sandbox` mark hota hai.
