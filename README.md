<div align="center">

![FamApp Gateway Banner](assets/banner.jpg)

# FamApp Payment Gateway

**Lightweight, self-hosted UPI payment verification API gateway for personal FamApp (FamPay) accounts.**  
Verify incoming payments automatically via **Gmail IMAP (Inbox + Spam)** or **Android MacroDroid Notification Webhook**, with an optional **AI fallback parser**.

</div>

---

## Why It's Smart & Unique

- **Unique Session ID (`XPAY_XXXXXXXX`) Per Payment:** Every checkout generates a dedicated `XPAY_XXXXXXXX` session ID embedded in the UPI `tn` note, with automatic `5m` expiry.
- **Anti-Mismatch Protection:** Matches by `XPAY_XXXXXXXX` session ID first, with automatic unique-paise (`+.01`) fallback if two users pay the exact same amount concurrently.
- **Checks BOTH `INBOX` & `[Gmail]/Spam`:** Polls **both** your Gmail `INBOX` and `[Gmail]/Spam` folders every few seconds — so even if payment alerts land in Spam, nothing is ever missed.
- **Late Payment Recovery:** If someone accidentally pays on a recently expired session, it still recovers and marks it `PAID`.
- **Dual Verification:**
  1. **Gmail IMAP Poller** — Polls `INBOX` + `[Gmail]/Spam` using a Google App Password.
  2. **Android Webhook** — Instant `POST` from MacroDroid / Tasker when a FamApp notification arrives.
- **AI Fallback Parser:** Uses `freemodel.in` (`claude-haiku-5.5` -> `gpt-6-luna` -> `glm-5.3-flash`) only when regex fails on unusual message formats.
- **Instant Cancel:** `POST /api/orders/:orderId/cancel` permanently cancels a session.

---

## What You Need

1. **Node.js 18+** & **pnpm**
2. **Your FamApp UPI ID** (e.g. `yourname@fam`)
3. **Gmail ID + 16-digit Google App Password** (for IMAP email polling) — *or* **MacroDroid** on Android
4. *(Optional)* **freemodel.in API Key** for AI fallback parsing

---

## Quick Start

### 1. Clone & Install
```bash
git clone https://github.com/UmangSattawan/famapp-gateway.git
cd famapp-gateway
pnpm install
```

### 2. Configure `.env`
Copy `.env.example` to `.env` and fill in your details:
```bash
cp .env.example .env
```

```env
PORT=3000
API_KEY=change-this-to-a-strong-secret-key
UPI_ID=yourname@fam
MERCHANT_NAME=YourStore
ORDER_EXPIRY_MINUTES=5

# Gmail IMAP (reads INBOX + [Gmail]/Spam)
GMAIL_USER=yourgmail@gmail.com
GMAIL_APP_PASSWORD=your16digitapppassword
EMAIL_POLL_SECONDS=4

# Optional AI Fallback (freemodel.in)
FREEMODEL_API_KEYS=
FREEMODEL_MODELS=claude-haiku-5.5,gpt-6-luna,glm-5.3-flash,deepseek-v4.1-flash-1017
```

### 3. Start the Server
```bash
pnpm start
```
Your gateway is now running at `http://localhost:3000` (or `https://example.com` when deployed).

---

## API Endpoints

> Replace `https://example.com` with `http://localhost:3000` for local testing.

### 1. Health Check
`GET https://example.com/health`

### 2. Create Payment Session
`POST https://example.com/api/orders`  
**Headers:** `x-api-key: <API_KEY>`  
**Body:**
```json
{
  "amount": 100,
  "uniquePaise": true,
  "deviceId": "DEV_12345"
}
```
Returns `orderId` (`XPAY_XXXXXXXX`), `amount`, `upiLink`, and `expiresAt`.

### 3. Check Payment Status
`GET https://example.com/api/orders/:orderId`  
Returns `status` (`PENDING` | `PAID` | `CANCELLED` | `EXPIRED`), `paid` (`true`/`false`), and `transactionId`.

### 4. Cancel Payment Session
`POST https://example.com/api/orders/:orderId/cancel`  
Permanently marks the session as `CANCELLED`.

### 5. Android Notification Webhook (MacroDroid)
`POST https://example.com/api/webhook/notification`  
**Headers:** `x-api-key: <API_KEY>`  
**Body:**
```json
{
  "title": "{not_title}",
  "text": "{notification}",
  "packageName": "com.fampay.in"
}
```

---

## Donate / Support

If this project helped you, feel free to send a chai/treat via UPI:
- **UPI ID:** `notumang@fam`
- **Quick UPI Link:** `upi://pay?pa=notumang@fam&pn=Umang&cu=INR`

---

## Website se jodo (API Integration)

### 1. Order banao (apni website ke server se)
```bash
curl -X POST https://your-domain.com/api/orders \
  -H "Content-Type: application/json" -H "x-api-key: YOUR_API_KEY" \
  -d '{"amount": 250, "merchantOrderId": "SHOP_1001", "callbackUrl": "https://your-shop.com/payment-callback"}'
# Response: { order: { orderId: "XPAY_XXXXXXXX", upiLink: "upi://pay?..." }, payUrl: "/pay/XPAY_XXXXXXXX" }
```
`merchantOrderId` = tumhare system ka order number (same id dobara bhejne par purana order hi return hoga).
Customer ko `payUrl` par redirect karo — wahan QR, UPI button aur auto status dikhega (BharatPe jaisa hosted page).

### 2. Payment confirm — callback (server-to-server)
Payment milte hi gateway tumhare `callbackUrl` par POST karega:
```json
{"event":"payment.paid","orderId":"XPAY_XXXXXXXX","merchantOrderId":"SHOP_1001","status":"PAID","amount":250,"utr":"5123..."}
```
Header `x-gateway-signature: sha256=<HMAC>` aayega — secret = `WEBHOOK_SECRET` (blank ho to `API_KEY`).
Node mein verify: `crypto.createHmac('sha256', SECRET).update(rawBody).digest('hex')` compare karo.
Callback fail ho to 3 baar retry hota hai. Browser se status bhi poll sakte ho: `GET /api/orders/:orderId`.

### 3. Phone setup (koi bhi ek ya teeno)
- **Notification (instant):** MacroDroid/Tasker me trigger = "Notification Received" (Google Pay / PhonePe / Paytm / FamApp / BharatPe choose karo) → action = HTTP POST `https://your-domain.com/api/webhook/notification`, header `x-api-key`, body `{"title":"{not_title}","text":"{notification}","packageName":"{not_package}"}`
- **SMS (sabse reliable):** MacroDroid trigger = "SMS Received" → wahi POST `https://your-domain.com/api/webhook/sms`, body `{"from":"{sms_from}","text":"{sms_body}"}`. Ya free app **SMS Forwarder** se webhook lagao.
- **Email:** `.env` me `GMAIL_USER` + App Password dalo — INBOX aur Spam dono poll honge.

### 4. Dashboard
`/admin` par API key dalne se total collection, aaj ka collection, orders aur har credit ka source (SMS/notification/email) dikhta hai.

> Note: `UPI_ID` koi bhi UPI id ho sakta hai (`@fam`, `@okaxis`, `@ybl`, `@paytm`...) — saari UPI payments is par aayengi.

---

## Partners (multi-client) + Email Login + Admin Settings

- **Master admin** `/admin` par email+password (`.env` me `ADMIN_EMAIL`/`ADMIN_PASSWORD`) ya master `API_KEY` se login karta hai.
- **Partner banao:** /admin → Partners → naam/email/password/UPI dalo → uski **apni API key** milegi. Partner apni website me wahi key lagayega.
- **Data isolation:** partner sirf apne orders/credits/stats dekhega (apni API key ya apne email login se). Master sab dekh sakta hai, ya kisi ek partner ka filter karke.
- **QR/UPI change:** /admin → QR/UPI Settings me apna UPI ID badlo — naye orders ka QR usi par banega. Partner bhi apni settings khud badal sakta hai.
- **Docs:** `/docs` par pura API guide + deploy se pehle test steps.

## Android APKs

| APK | Kaam |
|---|---|
| `android-capture/` (FamGateway Capture) | SMS + UPI notifications padh ke server par bhejta hai. App me server URL + API key dalo, SMS permission + Notification Access do. |
| `android-admin/` (FamGateway Admin) | Server URL dalo → /admin panel app me khulta hai (login, settings, partners, dashboard). |

Dono plain Java, koi external dependency nahi. Build: `cd android-capture && ./gradlew assembleDebug` (Android SDK chahiye).
