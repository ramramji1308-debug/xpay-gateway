# XPAY — VPS / Docker Deployment Guide

## Quick start (Docker)

```bash
git clone https://github.com/ramramji1308-debug/xpay-gateway.git
cd xpay-gateway
cp .env.example .env   # API_KEY, ADMIN_PASSWORD, UPI_ID, ENCRYPTION_KEY bharo
docker compose up -d --build
```

- App: http://localhost:3000 (admin: /admin, merchant: /merchant, docs: /docs)
- PostgreSQL + Redis bhi compose me shuru hote hain (migration ke liye ready; abhi app JSON store use karta hai, `data/` volume me rehta hai)

## Nginx + HTTPS (domain ke saath)

`nginx.conf` me `your-domain.com` ko apne domain se badlo, phir:

```bash
# pehle http par chalao, phir TLS lo:
docker compose up -d
certbot certonly --standalone -d your-domain.com   # ya apna DNS provider ka cert
# /etc/letsencrypt ke certs `certs/` folder me mount karke 443 block enable karo
```

## Backups (automated)

- App roz auto-backup banata hai (`data/backups/`, last 7) — VPS par is folder ko volume/backup drive par rakho.
- Manual: Admin Panel → Security & Backup → Download, ya `GET /api/backup/download`.
- PostgreSQL (migration ke baad): `pg_dump` cron`
  `0 2 * * * docker exec xpay-postgres-1 pg_dump -U xpay xpay | gzip > /backup/xpay-$(date +%F).sql.gz`

## Environment essentials

| Var | Matlab |
|---|---|
| `PORT` | 3000 (hosting khud set karta hai) |
| `API_KEY` | master API key (strong, secret rakho) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | super admin login |
| `ENCRYPTION_KEY` | dalne par DB file me secrets (apiSecret, email password, 2FA secret) AES-256-GCM encrypted jate hain |
| `AUTH_SECRET` | login token signing (khali = API_KEY use) |
| `RETENTION_DAYS` | purane logs auto-delete (default 90) |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | alerts |
| `RESEND_API_KEY` / `EMAIL_FROM` | email alerts |
| `MSG91_AUTH_KEY` / `MSG91_SENDER_ID` | SMS alerts |
| `PSP_WEBHOOK_SECRET` | bank/PSP final confirmation webhook ke liye |

## Database migration (JSON -> PostgreSQL)

1. `psql "$DATABASE_URL" -f database/schema.sql`
2. `node scripts/migrate-to-postgres.mjs data/db.json migrate-output.sql`
3. `psql "$DATABASE_URL" -f migrate-output.sql`

## Compliance note

Asli payment collection/settlement ke liye licensed bank/PSP partner aur RBI/NPCI framework zaroori hai. Ye software evidence, ledger aur records sambhalta hai — paisa movement authorized partner se hi karo.
