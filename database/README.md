# Database

## Abhi (runtime)

App `data/db.json` (JSON file store) par chalta hai — har entity (orders, transactions,
ledger, settlements, refunds, evidence, devices, tickets, logs…) isi ek file me hai,
har row par `partnerId` tenant isolation ke liye. Free hosting (Render free) ke liye
yehi kaafi hai; file `data/` volume me rehti hai aur roz auto-backup banta hai.

## Production target (PostgreSQL)

- `schema.sql` / `migrations/001_initial_schema.sql` — poori normalized schema
  (29 tables, FKs, indexes, tenant isolation via `merchant_id` har table par)
- `scripts/migrate-to-postgres.mjs` — live `db.json` padhkar PostgreSQL INSERT script banata hai:

```bash
psql "$DATABASE_URL" -f database/schema.sql
node scripts/migrate-to-postgres.mjs data/db.json migrate-output.sql
psql "$DATABASE_URL" -f migrate-output.sql
```

Migration ke baad app ko Postgres driver par switch karna hoga (roadmap: ARCHITECTURE.md).
Docker setup (`docker-compose.yml` repo root me) me PostgreSQL + Redis pehle se shamil hain.

## Tables ki list

Snake: admins, admin_roles, merchants, merchant_kyc, merchant_settings,
white_label_configs, api_credentials, payment_orders, transactions,
transaction_evidence, utr_references, bank_integrations, psp_integrations,
apk_devices, device_permissions, sms_evidence, notification_evidence,
email_accounts, email_evidence, email_sync_logs, settlements, refunds,
ledger_entries, webhook_events, api_logs, audit_logs, support_tickets,
complaints, notifications.
