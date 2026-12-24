# XPAY — Enterprise White-Label UPI Payment Gateway Architecture

## Current implementation (this repo, live)

Single Node.js/Express service (deploy anywhere: Render/VPS/Docker), JSON file store
(`data/db.json`) for small/single-instance deployments. Android APKs are plain Java
(no external dependencies). This is intentionally the *working core*; the relational
schema in `database/schema.sql` is the production target when volume grows.

```
                         ┌──────────────────────────────┐
  Customer browser ─────▶│  Hosted pay page  /pay/:id   │  (merchant branding + QR)
                         └──────────────┬───────────────┘
  Merchant website ──API key/HMAC──▶  ┌─▼─────────────────────────────┐
                                      │  XPAY Gateway (Express)        │
  Super Admin ──────email login────▶ │  ├─ Auth (API key / token /    │
  Merchant panel ───email login────▶ │  │   device token, TOTP 2FA)    │
                                      │  ├─ Orders + Verification Eng. │
  Capture APK ──SMS/Notif─────────▶  │  ├─ Evidence (SMS/Notif/Email) │
  Gmail IMAP poller ────────────────▶│  ├─ Ledger / Settlements       │
                                      │  ├─ Refunds / Devices / Logs   │
                                      │  └─ Callback dispatcher (HMAC) │
                                      └──────┬─────────────────────────┘
                                  Telegram alerts (optional env)
```

## Modules

| Module | Where | Status |
|---|---|---|
| Super Admin panel | `public/admin.html` (`/admin`) | ✅ platform stats, merchants, commission/limits, settlements, refunds, ledger, evidence, devices, tickets, CSV |
| Merchant panel | `public/merchant.html` (`/merchant`) | ✅ balance (ledger), create payment link, transactions CSV, API keys, webhook/IP settings, 2FA, tickets, devices |
| Customer pay page | `public/pay.html` (`/pay/:orderId`) | ✅ white-label brand/logo/colors, dynamic or uploaded QR, countdown, auto status |
| API keys + secret | Partner record (`apiKey`, `apiSecret`) | ✅ per-merchant, regenerate, callback HMAC with secret |
| Verification engine | `src/store.js` match + evidence in `db.evidence` | ✅ amount+session match, UTR dedup, statuses below |
| Email verification | `src/emailPoller.js` (IMAP INBOX+Spam) | ✅ (App Password; OAuth = future, see roadmap) |
| SMS/Notification | Capture APK + webhooks | ✅ consent-based, payment apps/send​ers only |
| Ledger | `db.ledger` CREDIT/FEE/REFUND entries | ✅ created on match + refund approval |
| Settlements | `db.settlements` | ✅ manual creation/approval records (money moves via bank/PSP) |
| Refunds | `db.refunds` | ✅ request → admin approve → ledger (money via PSP) |
| Devices | `db.devices` + tokens | ✅ register/sync/revoke |
| Logs | `db.apiLogs`, `webhookLogs`, `auditLogs` | ✅ |
| Rate limit / IP whitelist | in-memory buckets, partner `allowedIps` | ✅ |
| Notifications | `src/notify.js` Telegram | ✅ optional |

## Verification statuses

Order `status`: `PENDING | PAID | EXPIRED | CANCELLED` (outer payment state).
Order `verificationStatus`: `CREATED → EVIDENCE_RECEIVED/EVIDENCE_MATCHED → BANK_CONFIRMED`
(only set by master via `POST /api/orders/:id/confirm-bank` after bank/PSP reconciliation).
Evidence records: `MATCHED | UNMATCHED | DUPLICATE`.
**Rule:** SMS/notification/email is *evidence*; final settlement-grade confirmation is
bank/PSP reconciliation. Screenshot uploads are never accepted as proof.

## Tenant isolation

Every order/transaction/ledger/evidence/device row carries `partnerId`.
Merchant-scoped APIs force `partnerId = caller` (ignores query filters);
master sees all or one partner via `?partnerId=`. Public pay/config endpoints resolve
branding strictly from the order's own partner.

## Production roadmap (schema provided)

1. Move JSON store → PostgreSQL using `database/schema.sql` (normalized, indexes, FKs).
2. Redis/BullMQ for callback retries + email polling; WebSocket for live admin feed.
3. Gmail OAuth2 (instead of App Password) + provider-confirmed webhooks from a licensed PSP.
4. S3-compatible storage for logo/QR images (currently base64 in DB, capped 500KB).
5. Docker + Nginx + managed backups/monitoring on VPS.

## Compliance boundary

This software records orders and *evidence*. Collecting/settling customer money at
scale requires an authorized bank/PSP partner and applicable RBI/NPCI compliance.
Do not use evidence-only matching as the sole basis for fund settlement in production.

## Project folder structure

```
famapp-gateway/
├── src/                 backend (Express, ES modules)
│   ├── server.js        routes: orders, auth, partners, settlements, refunds,
│   │                    devices, disputes, complaints, backup, analytics, SSE
│   ├── store.js         JSON DB + ledger recording + txStatus lifecycle + encryption at rest
│   ├── parser.js        UPI credit parser (SMS/notification/email text)
│   ├── aiParser.js      optional AI fallback parser
│   ├── emailPoller.js   Gmail IMAP poller (INBOX + Spam, per-merchant accounts)
│   ├── callback.js      HMAC signed merchant webhooks (retry x3)
│   ├── notify.js        Telegram / Email (Resend) / SMS (MSG91) alerts
│   └── auth.js          password hashing, tokens, TOTP 2FA
├── public/              admin.html · merchant.html · pay.html · invoice.html · docs.html · demo.html
├── android-capture/     Capture APK (Android Studio project) — SMS + notifications
├── android-admin/       Admin APK (WebView panel + gallery file chooser)
├── database/            schema.sql · migrations/001 · README (Postgres target)
├── scripts/             migrate-to-postgres.mjs
├── tests/               integration tests (see tests/README.md)
├── docs/API.md          API reference (same content as /docs page)
├── Dockerfile · docker-compose.yml · nginx.conf
├── DEPLOY.md · DEPLOY-VPS.md · INSTALL.md · SECURITY.md
└── data/                runtime DB + auto backups (gitignored)
```
