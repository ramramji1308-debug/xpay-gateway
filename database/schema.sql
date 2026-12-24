-- XPAY production PostgreSQL schema (target architecture).
-- Current live code uses a JSON store with the same entity shapes; migrate table-by-table.
-- All tenant-owned tables carry merchant_id for isolation; index it everywhere.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE admins (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email       CITEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role        TEXT NOT NULL DEFAULT 'super_admin', -- super_admin | finance | support
  totp_secret TEXT,
  totp_enabled BOOLEAN NOT NULL DEFAULT false,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE merchants (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_name   TEXT NOT NULL,
  legal_name      TEXT,
  email           CITEXT UNIQUE NOT NULL,
  password_hash   TEXT NOT NULL,
  phone           TEXT,
  status          TEXT NOT NULL DEFAULT 'pending', -- pending|active|suspended|rejected
  commission_percent NUMERIC(6,3) NOT NULL DEFAULT 0,
  fixed_fee       NUMERIC(12,2) NOT NULL DEFAULT 0,
  daily_limit     NUMERIC(14,2),
  monthly_limit   NUMERIC(14,2),
  allowed_ips     TEXT[] NOT NULL DEFAULT '{}',
  totp_secret     TEXT,
  totp_enabled    BOOLEAN NOT NULL DEFAULT false,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE merchant_kyc (
  merchant_id UUID PRIMARY KEY REFERENCES merchants(id) ON DELETE CASCADE,
  pan           TEXT,
  gstin         TEXT,
  address       TEXT,
  bank_account_last4 TEXT,
  ifsc          TEXT,
  status        TEXT NOT NULL DEFAULT 'pending', -- pending|verified|rejected
  document_refs JSONB NOT NULL DEFAULT '[]',
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE white_label_configs (
  merchant_id   UUID PRIMARY KEY REFERENCES merchants(id) ON DELETE CASCADE,
  brand_name    TEXT NOT NULL,
  logo_url      TEXT,
  primary_color TEXT NOT NULL DEFAULT '#4f46e5',
  secondary_color TEXT NOT NULL DEFAULT '#9333ea',
  custom_domain TEXT,
  support_email TEXT,
  support_phone TEXT,
  features      JSONB NOT NULL DEFAULT '{}', -- e.g. {"qrUpload":true,"telegram":false}
  plan          TEXT NOT NULL DEFAULT 'free', -- free|monthly|yearly
  plan_expires_at TIMESTAMPTZ
);

CREATE TABLE api_credentials (
  merchant_id UUID PRIMARY KEY REFERENCES merchants(id) ON DELETE CASCADE,
  api_key     TEXT UNIQUE NOT NULL,
  api_secret_hash TEXT NOT NULL, -- store hash; show secret once at generation
  sandbox_key TEXT UNIQUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  rotated_at  TIMESTAMPTZ
);

CREATE TABLE payment_orders (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id     UUID NOT NULL REFERENCES merchants(id),
  order_ref       TEXT NOT NULL,              -- XPAY_XXXXXXXX
  merchant_order_id TEXT,
  amount          NUMERIC(14,2) NOT NULL,
  base_amount     NUMERIC(14,2) NOT NULL,
  currency        TEXT NOT NULL DEFAULT 'INR',
  status          TEXT NOT NULL DEFAULT 'CREATED', -- CREATED|PENDING|PROCESSING|EVIDENCE_RECEIVED|SUCCESS|FAILED|EXPIRED|DUPLICATE|MANUAL_REVIEW|REFUND_PENDING|REFUNDED
  bank_confirmed  BOOLEAN NOT NULL DEFAULT false,
  callback_url    TEXT,
  metadata        JSONB NOT NULL DEFAULT '{}',
  expires_at      TIMESTAMPTZ,
  paid_at         TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, order_ref),
  UNIQUE (merchant_id, merchant_order_id)
);
CREATE INDEX idx_orders_merchant_created ON payment_orders(merchant_id, created_at DESC);
CREATE INDEX idx_orders_status ON payment_orders(status);

CREATE TABLE transactions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id    UUID REFERENCES payment_orders(id),
  merchant_id UUID NOT NULL REFERENCES merchants(id),
  amount      NUMERIC(14,2) NOT NULL,
  utr         TEXT,
  sender_name TEXT,
  source      TEXT NOT NULL, -- sms|notification|email|psp|bank
  source_app  TEXT,
  raw_ref     TEXT,          -- minimal evidence identifier (never OTP/PIN content)
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_transactions_utr ON transactions(utr) WHERE utr IS NOT NULL;
CREATE INDEX idx_txn_merchant_time ON transactions(merchant_id, received_at DESC);

CREATE TABLE transaction_evidence (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID REFERENCES merchants(id),
  order_id    UUID REFERENCES payment_orders(id),
  source      TEXT NOT NULL, -- sms|notification|email
  amount      NUMERIC(14,2),
  utr         TEXT,
  sender      TEXT,
  status      TEXT NOT NULL, -- MATCHED|UNMATCHED|DUPLICATE
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE bank_integrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID REFERENCES merchants(id),
  provider TEXT NOT NULL, -- licensed PSP/bank code
  account_ref TEXT,
  status TEXT NOT NULL DEFAULT 'disabled',
  config JSONB NOT NULL DEFAULT '{}'
);

CREATE TABLE apk_devices (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES merchants(id),
  device_ref  TEXT UNIQUE NOT NULL,
  token_hash  TEXT NOT NULL,
  revoked     BOOLEAN NOT NULL DEFAULT false,
  sms_processed INT NOT NULL DEFAULT 0,
  notifications_processed INT NOT NULL DEFAULT 0,
  emails_processed INT NOT NULL DEFAULT 0,
  last_sync_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE email_accounts (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES merchants(id),
  provider    TEXT NOT NULL, -- gmail_oauth|imap
  account_ref TEXT NOT NULL, -- masked identifier, never password
  sync_inbox  BOOLEAN NOT NULL DEFAULT true,
  sync_spam   BOOLEAN NOT NULL DEFAULT true,
  status      TEXT NOT NULL DEFAULT 'disconnected',
  last_sync_at TIMESTAMPTZ,
  UNIQUE (merchant_id, account_ref)
);

CREATE TABLE email_sync_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email_account_id UUID NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  folder TEXT NOT NULL, -- INBOX|SPAM|TRASH
  scanned INT NOT NULL DEFAULT 0,
  matched INT NOT NULL DEFAULT 0,
  duplicates INT NOT NULL DEFAULT 0,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE settlements (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES merchants(id),
  amount      NUMERIC(14,2) NOT NULL,
  status      TEXT NOT NULL DEFAULT 'PENDING', -- PENDING|SETTLED|FAILED
  bank_ref    TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  settled_at  TIMESTAMPTZ
);

CREATE TABLE refunds (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id    UUID NOT NULL REFERENCES payment_orders(id),
  merchant_id UUID NOT NULL REFERENCES merchants(id),
  amount      NUMERIC(14,2) NOT NULL,
  reason      TEXT,
  status      TEXT NOT NULL DEFAULT 'REQUESTED', -- REQUESTED|APPROVED|REJECTED|COMPLETED
  psp_refund_ref TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE ledger_entries (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES merchants(id),
  order_id    UUID REFERENCES payment_orders(id),
  type        TEXT NOT NULL, -- CREDIT|FEE|REFUND|SETTLEMENT
  amount      NUMERIC(14,2) NOT NULL, -- signed
  utr         TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_ledger_merchant_time ON ledger_entries(merchant_id, created_at DESC);

CREATE TABLE webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES merchants(id),
  order_id UUID REFERENCES payment_orders(id),
  url TEXT NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  delivered BOOLEAN NOT NULL DEFAULT false,
  last_status INT,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE api_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID REFERENCES merchants(id),
  method TEXT NOT NULL, path TEXT NOT NULL, status INT,
  ip INET, at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor TEXT NOT NULL, role TEXT, action TEXT NOT NULL, detail TEXT,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE support_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES merchants(id),
  subject TEXT NOT NULL, message TEXT NOT NULL, reply TEXT,
  status TEXT NOT NULL DEFAULT 'OPEN',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID REFERENCES merchants(id),
  channel TEXT NOT NULL, -- telegram|email|webhook
  event TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}',
  sent BOOLEAN NOT NULL DEFAULT false,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
