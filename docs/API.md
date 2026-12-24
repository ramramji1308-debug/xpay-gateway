# XPAY Payment Gateway API

Base URL: `https://your-domain.com` · Prefix: `/api` (aur `/api/v1` alias, response me `X-Api-Version: 1`)
Live interactive docs: `<host>/docs`

## Authentication

- **API key:** header `x-api-key: <key>` (master ya merchant ki apni key)
- **Login token:** `POST /api/auth/login` {email, password} → 24h HMAC token (`Authorization: Bearer …`), `POST /api/auth/refresh` se slide hota hai
- **Device token:** Capture APK `x-device-token` header use karta hai

## Endpoints

| Method & Path | Auth | Kaam |
|---|---|---|
| `POST /api/orders` | key | Payment banao. Body: `{amount, merchantOrderId?, callbackUrl?, expiryMinutes?(1-120), upiAccountId?, uniquePaise?, note?, metadata?}` → `{order:{orderId, upiLink, amount…}, payUrl}` |
| `GET /api/orders/:id/qr.png` | public | QR image (dynamic ya uploaded static) |
| `GET /api/orders/:id` | public | Status: `status, txStatus, paid, utr, bankConfirmed, verificationStatus, evidenceStrength, suspicious` |
| `POST /api/orders/:id/cancel` | public | Order band karo |
| `GET /api/orders?search=&from=&to=&minAmount=&maxAmount=&status=&limit=` | key | Orders list (merchant scoped) |
| `GET /api/transactions?…` | key | Credit transactions list |
| `POST /api/refunds` | key | Refund initiate `{orderId, amount?, reason?}` → REQUESTED (admin approve karega) |
| `GET /api/refunds/:id` | key | Refund status |
| `GET /api/refunds/track?orderId=` | public | Customer refund tracking |
| `GET /api/balance` | key | `{balance(total ledger), availableBalance, settledTotal, pendingSettlements}` |
| `GET /api/settlements` | key | Settlement history |
| `GET /api/analytics/daily?days=7` | key | Daily collection + success rate |
| `GET /api/analytics/upi-accounts` | key | Per-UPI-account routing stats |
| `POST /api/webhook/test` | key | Callback URL par signed test ping |
| `POST /api/test/simulate-credit` | key(own order) | Sandbox credit simulate |
| `GET /api/transactions.csv` / `orders.csv` / `settlements.csv` | key | CSV/Excel exports (filters lagu) |
| `POST /api/psp/webhook` | PSP secret | Bank/PSP final confirmation → SUCCESS |

## Webhooks (gateway → merchant)

Events: `payment.paid` (evidence match, `bankConfirmed` field hota hai), `payment.confirmed` (bank/PSP confirm), `payment.failed`, `refund.approved`, `settlement.settled`, `test.ping`.
Har event: header `x-gateway-event`, `x-gateway-signature: sha256=<hmac>` (secret = merchant apiSecret ya server `WEBHOOK_SECRET`), body me unique `eventId` — retry par duplicate roko isse. 3 retry ke saath delivery, saare attempts Webhook Logs me.

## Idempotency & limits

- Ek merchant ke liye `merchantOrderId` unique — dobara bhejne par wahi order return hota hai.
- Rate limits: orders 60/min/account, API 600/min/IP, login 20/min (5 galat try = 15 min lockout).

## Errors

`400` validation · `401` key/token galat · `403` permission/IP · `404` nahi mila · `429` rate/lockout · `503` PSP not configured.

## Sandbox

`POST /api/test/simulate-credit` se apne pending order par test payment simulate karo (evidence me `source: sandbox` mark hota hai). Asli confirmation sirf SMS/notification/email evidence ya PSP webhook se aati hai — simulator real payment confirm nahi karta.
