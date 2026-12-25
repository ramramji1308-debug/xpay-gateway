# XPAY Security Documentation

## Implemented controls

| Area | Implementation |
|---|---|
| Authentication | API key (per merchant), email+password login (scrypt hash), HMAC login tokens (24h, sliding refresh), device tokens (hashed at rest) |
| Authorization | RBAC: master / sub-admin (finance, support, viewer) / merchant permissions (9 granular flags, server-enforced) + tenant isolation on every scoped query |
| 2FA | TOTP (RFC 6238) for master and merchants; login gated until code verified |
| Rate limiting | Orders 60/min per account, API 600/min per IP, login 20/min |
| Brute-force lockout | 5 failed logins in 15 min → account locked 15 min (429) |
| IP whitelisting | Per-merchant `allowedIps` enforced on every authenticated request |
| Webhook security | HMAC-SHA256 signature (`x-gateway-signature`), `eventId` idempotency, 3 retries |
| API idempotency | `merchantOrderId` unique per merchant — retries never double-create |
| Duplicate prevention | UTR dedup at evidence layer + `ledgerRecorded` guard (one CREDIT per order) |
| Fraud detection | Suspicious rules: large amount, near-limit amount, same-sender velocity, duplicate-UTR burst, unmatched large credit → alerts + order flags |
| Audit | Audit log for admin actions (merchant create/update, settlements, refunds, device revoke, credential regen, backup restore, password change…), API logs, webhook logs, login history |
| Encryption at rest | `ENCRYPTION_KEY` set karne par `apiSecret`, email app passwords aur TOTP secrets DB file me AES-256-GCM encrypted jate hain |
| Android | Device token AndroidKeyStore AES-GCM encrypted on-device; on-device SMS filter (OTP/PIN never leaves the phone); only user-selected notification apps; device revocation = remote disconnect |
| Backups | Daily auto-backup (7 copies) + manual download/restore; retention prune (default 90 days for logs) |
| Secrets | All secrets via environment variables; masked in panels (API keys show first 8 chars in lists) |

## Verification model (important)

SMS / notification / email are **evidence**, not final proof:

```
order PENDING ──evidence match──▶ EVIDENCE_RECEIVED (+ webhook payment.paid, bankConfirmed=false)
                weak evidence ──▶ MANUAL_REVIEW
     PSP/bank confirm ──────────▶ SUCCESS       (+ webhook payment.confirmed)
```

Final settlement-grade status comes only from bank/PSP confirmation
(`POST /api/psp/webhook` with `PSP_WEBHOOK_SECRET`, or master `confirm-bank`).
Screenshots are never accepted as proof (no such endpoint exists).

## Compliance boundary

Live payment collection and settlement require a licensed bank/PSP partner and the
applicable RBI/NPCI/privacy framework. This software records orders, evidence and
ledger entries; it does not hold or move customer funds itself. Do not launch
payment aggregation without the required authorization and legal structure.

## Production checklist

- [ ] Set strong `API_KEY`, `ADMIN_PASSWORD`, `AUTH_SECRET`, `ENCRYPTION_KEY` in hosting env (never commit `.env`). Jab tak `ADMIN_PASSWORD` env set nahi, fresh DB par built-in default master login (`Jaat` / panel me bataya password — sirf scrypt hash code me hai) chalta hai; production me env set karke usse override karo.
- [ ] Serve only over HTTPS (Render/VPS+Nginx TLS)
- [ ] Set `PSP_WEBHOOK_SECRET` and complete PSP integration before treating evidence-paid orders as settled
- [ ] Enable Telegram/Email/SMS alerts with real provider keys
- [ ] Review Suspicious Alerts daily (`/admin` → Security Alerts)
- [ ] Download backups on a schedule to separate storage (`data/backups`)
- [ ] Keep `RETENTION_DAYS` per your data policy; export CSVs before prune if needed
