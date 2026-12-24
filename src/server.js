import 'dotenv/config';
import crypto from 'node:crypto';
import cors from 'cors';
import express from 'express';
import QRCode from 'qrcode';
import { parseCreditMessage } from './parser.js';
import { parseWithAI } from './aiParser.js';
import { firePaymentCallback } from './callback.js';
import { hashPassword, verifyPassword, makeToken, verifyToken } from './auth.js';
import { expireOldOrders, matchOrderForTransaction, readDb, writeDb } from './store.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startEmailPoller } from './emailPoller.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

const app = express();
const PORT = Number(process.env.SERVER_PORT) || Number(process.env.PORT) || 3000;
const API_KEY = process.env.API_KEY || '';
const UPI_ID = process.env.UPI_ID || 'yourname@fam';
const MERCHANT_NAME = process.env.MERCHANT_NAME || 'XPAY';
const BUSINESS_NAME = process.env.BUSINESS_NAME || MERCHANT_NAME;
const ORDER_EXPIRY_MINUTES = Number(process.env.ORDER_EXPIRY_MINUTES) || 5;

app.use(cors());
app.use(express.json({ limit: '2mb' })); // QR image upload (base64) ke liye

const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'admin@famgateway.local').toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
if (!process.env.ADMIN_PASSWORD) {
  console.warn('WARNING: ADMIN_PASSWORD set nahi hai — default "admin123" chalega. Production se pehle .env me ADMIN_PASSWORD + AUTH_SECRET badlo!');
}

// ---- Accounts: master (env API_KEY / admin email) + partners (db, apni apiKey + apna UPI) ----
function findPartnerByApiKey(key) {
  if (!key) return null;
  const db = readDb();
  return (db.partners || []).find((p) => p.active !== false && p.apiKey === key) || null;
}

function accountFromApiKey(key) {
  if (!key) return null;
  if (API_KEY && key === API_KEY) return { id: 'master', role: 'master', email: ADMIN_EMAIL };
  const p = findPartnerByApiKey(key);
  if (p) return { id: p.id, role: 'partner', email: p.email, partner: p };
  return null;
}

function authAccount(req) {
  const auth = req.headers.authorization || '';
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const tokenData = verifyToken(bearer || req.headers['x-auth-token'] || '');
  if (tokenData) {
    if (tokenData.role === 'master') return { id: 'master', role: 'master', email: tokenData.email };
    const db = readDb();
    const p = (db.partners || []).find((x) => x.id === tokenData.sub && x.active !== false);
    if (p) return { id: p.id, role: 'partner', email: p.email, partner: p };
    if (tokenData.role === 'partner') return null; // partner deleted/deactivated
  }
  return accountFromApiKey(req.headers['x-api-key'] || req.query.apiKey || '');
}

function requireAuth(req, res, next) {
  const account = authAccount(req);
  if (!account) {
    if (!API_KEY) { req.account = { id: 'master', role: 'master', email: ADMIN_EMAIL }; return next(); }
    return res.status(401).json({ ok: false, error: 'Invalid or missing x-api-key / login token' });
  }
  req.account = account;
  return next();
}

function requireMaster(req, res, next) {
  const account = authAccount(req);
  if (!account || account.role !== 'master') {
    return res.status(403).json({ ok: false, error: 'Sirf master admin ke liye hai' });
  }
  req.account = account;
  return next();
}

// Purana naam backward-compat ke liye (apiKey ke saath ab partner key bhi chalti hai)
const requireApiKey = requireAuth;

// Partner filter: partner sirf apna data dekhega; master default sab (query ?partnerId= se filter)
function scopedPartnerId(req) {
  if (req.account?.role === 'partner') return req.account.id;
  return req.query.partnerId || null;
}

function accountSettings(account, db) {
  if (account?.role === 'partner') {
    const p = (db.partners || []).find((x) => x.id === account.id) || account.partner || {};
    return {
      upiId: p.upiId || UPI_ID,
      merchantName: p.merchantName || MERCHANT_NAME,
      businessName: p.businessName || p.name || BUSINESS_NAME,
      callbackUrl: p.callbackUrl || null,
      qrImage: p.qrImage || null,
      useUploadedQr: Boolean(p.useUploadedQr),
    };
  }
  const m = db.masterSettings || {};
  return {
    upiId: m.upiId || UPI_ID,
    merchantName: m.merchantName || MERCHANT_NAME,
    businessName: m.businessName || BUSINESS_NAME,
    callbackUrl: m.callbackUrl || null,
    qrImage: m.qrImage || null,
    useUploadedQr: Boolean(m.useUploadedQr),
  };
}

function callbackSecretFor(order, db) {
  if (process.env.WEBHOOK_SECRET) return process.env.WEBHOOK_SECRET;
  const p = (db.partners || []).find((x) => x.id === order.partnerId);
  return p?.apiKey || API_KEY || '';
}

function publicPartner(p) {
  const { passwordHash, qrImage, ...rest } = p;
  return rest;
}

app.get('/demo', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'demo.html')));
// Hosted checkout page (BharatPe-style): /pay/:orderId
app.get('/pay/:orderId', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'pay.html')));
app.get('/admin', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'admin.html')));
app.get('/docs', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'docs.html')));

// Public config for the hosted pay page. ?orderId= dene par us order ke partner ki
// UPI ID / business name aayega (partner-wise QR/UPI alag-alag).
app.get('/api/config', (req, res) => {
  const db = readDb();
  if (req.query.orderId) {
    const order = db.orders.find((o) => o.orderId === req.query.orderId);
    if (order) {
      const settings = accountSettings({ role: order.partnerId === 'master' ? 'master' : 'partner', id: order.partnerId }, db);
      return res.json({ ok: true, businessName: settings.businessName, merchantName: settings.merchantName, upiId: settings.upiId, orderId: order.orderId, amount: order.amount, uploadedQr: Boolean(settings.useUploadedQr && settings.qrImage) });
    }
  }
  res.json({ ok: true, businessName: BUSINESS_NAME, merchantName: MERCHANT_NAME, upiId: UPI_ID });
});

// ---- Email login ----
app.post('/api/auth/login', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!email || !password) return res.status(400).json({ ok: false, error: 'email aur password chahiye' });

  if (email === ADMIN_EMAIL && password === ADMIN_PASSWORD) {
    const token = makeToken({ sub: 'master', role: 'master', email });
    return res.json({ ok: true, token, account: { id: 'master', role: 'master', email, name: 'Master Admin' } });
  }

  const db = readDb();
  const p = (db.partners || []).find((x) => x.email?.toLowerCase() === email && x.active !== false);
  if (p && verifyPassword(password, p.passwordHash)) {
    const token = makeToken({ sub: p.id, role: 'partner', email: p.email });
    return res.json({ ok: true, token, account: { id: p.id, role: 'partner', email: p.email, name: p.name, businessName: p.businessName || p.name } });
  }
  return res.status(401).json({ ok: false, error: 'Email ya password galat hai' });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  const db = readDb();
  const { qrImage, ...settings } = accountSettings(req.account, db);
  res.json({ ok: true, account: { id: req.account.id, role: req.account.role, email: req.account.email }, settings: { ...settings, hasQrImage: Boolean(qrImage) } });
});

// ---- Apni settings: UPI ID (QR isi se banta hai), business/merchant name, callback URL ----
app.get('/api/settings', requireAuth, (req, res) => {
  res.json({ ok: true, settings: accountSettings(req.account, readDb()) });
});

app.put('/api/settings', requireAuth, (req, res) => {
  const { upiId, merchantName, businessName, callbackUrl, qrImage, useUploadedQr } = req.body || {};
  if (qrImage !== undefined && qrImage !== null) {
    const ok = /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(String(qrImage)) && String(qrImage).length < 900000;
    if (!ok) return res.status(400).json({ ok: false, error: 'QR image sahi nahi hai (PNG/JPG, 500KB se kam)' });
  }
  if (upiId !== undefined && !/^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(String(upiId).trim())) {
    return res.status(400).json({ ok: false, error: 'Sahi UPI ID dalo (jaise name@okaxis)' });
  }
  const db = readDb();
  const patch = {};
  if (upiId !== undefined) patch.upiId = String(upiId).trim();
  if (merchantName !== undefined) patch.merchantName = String(merchantName).trim();
  if (businessName !== undefined) patch.businessName = String(businessName).trim();
  if (callbackUrl !== undefined) patch.callbackUrl = String(callbackUrl || '').trim() || null;
  if (qrImage !== undefined) patch.qrImage = qrImage || null;
  if (useUploadedQr !== undefined) patch.useUploadedQr = Boolean(useUploadedQr);

  if (req.account.role === 'partner') {
    const p = db.partners.find((x) => x.id === req.account.id);
    if (!p) return res.status(404).json({ ok: false, error: 'Partner nahi mila' });
    Object.assign(p, patch);
  } else {
    db.masterSettings = { ...(db.masterSettings || {}), ...patch };
  }
  writeDb(db);
  return res.json({ ok: true, settings: accountSettings(req.account, db), note: 'Naye orders naye UPI ID se banenge; purane orders par purana QR rahega.' });
});

// ---- Partners (master admin hi bana/badal sakta hai; har partner ka data alag) ----
app.get('/api/partners', requireMaster, (_req, res) => {
  const db = readDb();
  res.json({ ok: true, partners: (db.partners || []).map(publicPartner) });
});

app.post('/api/partners', requireMaster, (req, res) => {
  const { name, email, password, upiId = '', merchantName = '', businessName = '', callbackUrl = '' } = req.body || {};
  if (!name || !email || !password) return res.status(400).json({ ok: false, error: 'name, email aur password chahiye' });
  const db = readDb();
  if ((db.partners || []).some((p) => p.email?.toLowerCase() === String(email).toLowerCase())) {
    return res.status(400).json({ ok: false, error: 'Ye email pehle se hai' });
  }
  const partner = {
    id: `PAR_${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    name: String(name), email: String(email).toLowerCase(),
    passwordHash: hashPassword(password),
    apiKey: crypto.randomBytes(24).toString('hex'),
    upiId: String(upiId || ''), merchantName: String(merchantName || ''),
    businessName: String(businessName || name), callbackUrl: String(callbackUrl || '') || null,
    active: true, createdAt: new Date().toISOString(),
  };
  db.partners.push(partner);
  writeDb(db);
  return res.status(201).json({ ok: true, partner: publicPartner(partner), note: 'apiKey abhi copy karlo — partner ko website me lagani hai' });
});

app.put('/api/partners/:id', requireMaster, (req, res) => {
  const db = readDb();
  const p = (db.partners || []).find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ ok: false, error: 'Partner nahi mila' });
  const { name, upiId, merchantName, businessName, callbackUrl, active, password } = req.body || {};
  if (name !== undefined) p.name = String(name);
  if (upiId !== undefined) p.upiId = String(upiId);
  if (merchantName !== undefined) p.merchantName = String(merchantName);
  if (businessName !== undefined) p.businessName = String(businessName);
  if (callbackUrl !== undefined) p.callbackUrl = String(callbackUrl || '') || null;
  if (active !== undefined) p.active = Boolean(active);
  if (password) p.passwordHash = hashPassword(password);
  writeDb(db);
  return res.json({ ok: true, partner: publicPartner(p) });
});

app.post('/api/partners/:id/regenerate-key', requireMaster, (req, res) => {
  const db = readDb();
  const p = (db.partners || []).find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ ok: false, error: 'Partner nahi mila' });
  p.apiKey = crypto.randomBytes(24).toString('hex');
  writeDb(db);
  return res.json({ ok: true, apiKey: p.apiKey, partner: publicPartner(p) });
});

// Health check
app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'xpay-gateway', time: new Date().toISOString() });
});

// 1. Create a payment order / session (5-min expiry, expires old PENDING for same deviceId)
app.post('/api/orders', requireApiKey, (req, res) => {
  const { amount, note = '', metadata = {}, uniquePaise = true, deviceId = null, merchantOrderId = null, callbackUrl = null } = req.body || {};
  const parsedAmount = Number(amount);

  if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    return res.status(400).json({ ok: false, error: 'Valid positive amount is required' });
  }

  const db = readDb();
  expireOldOrders(db, ORDER_EXPIRY_MINUTES);

  const settings = accountSettings(req.account, db);
  const partnerId = req.account.id;

  // Idempotency (per partner): same merchantOrderId already created -> return it
  if (merchantOrderId) {
    const existing = db.orders.find((o) => o.merchantOrderId === merchantOrderId && (o.partnerId || 'master') === partnerId);
    if (existing) return res.status(200).json({ ok: true, order: existing, payUrl: `/pay/${existing.orderId}` });
  }

  // Expire any previous PENDING session for the same deviceId when user clicks again
  if (deviceId) {
    for (const o of db.orders) {
      if (o.status === 'PENDING' && o.deviceId === deviceId) {
        o.status = 'EXPIRED';
      }
    }
  }

  const baseAmount = Math.round(parsedAmount * 100) / 100;
  let finalAmount = baseAmount;

  if (uniquePaise) {
    const activeAmounts = new Set(
      db.orders.filter((o) => o.status === 'PENDING').map((o) => o.amount.toFixed(2))
    );
    // Use exact baseAmount first; only add unique paise (.01 - .99) if another PENDING session already uses it
    for (let p = 0; p <= 99; p++) {
      const candidate = Math.round((baseAmount + p / 100) * 100) / 100;
      if (!activeAmounts.has(candidate.toFixed(2))) {
        finalAmount = candidate;
        break;
      }
    }
  }

  const orderId = `XPAY_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const createdAtMs = Date.now();
  const expiresAt = new Date(createdAtMs + ORDER_EXPIRY_MINUTES * 60 * 1000).toISOString();

  // Always embed orderId in the UPI note so the credit can be matched by session ID,
  // even when the caller passes a custom note.
  const tn = note ? `${note} ${orderId}`.slice(0, 80) : orderId;

  const upiParams = new URLSearchParams({
    pa: settings.upiId,
    pn: settings.merchantName,
    am: finalAmount.toFixed(2),
    cu: 'INR',
    tn,
  });

  const order = {
    orderId,
    sessionId: orderId,
    partnerId,
    merchantOrderId: merchantOrderId || null,
    callbackUrl: callbackUrl || settings.callbackUrl || null,
    deviceId,
    baseAmount,
    amount: finalAmount,
    note: tn,
    metadata,
    status: 'PENDING',
    latePayment: false,
    upiLink: `upi://pay?${upiParams.toString()}`,
    createdAt: new Date(createdAtMs).toISOString(),
    expiresAt,
    paidAt: null,
    transactionId: null,
  };

  db.orders.unshift(order);
  writeDb(db);

  return res.status(201).json({ ok: true, order, payUrl: `/pay/${orderId}` });
});

// QR image for the order's UPI link (scan with any UPI app).
// Agar account ne apna uploaded QR on kiya hai to wahi static QR dikhega,
// warna amount ke saath auto-generated QR banega.
app.get('/api/orders/:orderId/qr.png', async (req, res) => {
  const db = readDb();
  const order = db.orders.find((o) => o.orderId === req.params.orderId);
  if (!order) return res.status(404).json({ ok: false, error: 'Order not found' });

  const settings = accountSettings({ role: order.partnerId === 'master' ? 'master' : 'partner', id: order.partnerId }, db);
  if (settings.useUploadedQr && settings.qrImage) {
    const m = String(settings.qrImage).match(/^data:([^;]+);base64,(.*)$/s);
    if (m) return res.type(m[1]).send(Buffer.from(m[2], 'base64'));
  }
  res.type('png').send(await QRCode.toBuffer(order.upiLink, { width: 420, margin: 2 }));
});

// Dashboard numbers (partner sirf apna; master sab ya ?partnerId= filter)
app.get('/api/stats', requireAuth, (req, res) => {
  const db = readDb();
  expireOldOrders(db, ORDER_EXPIRY_MINUTES);
  const pid = scopedPartnerId(req);
  const scoped = (list) => (pid ? list.filter((o) => (o.partnerId || 'master') === pid) : list);
  const paid = scoped(db.orders).filter((o) => o.status === 'PAID');
  const today = new Date().toDateString();
  const sum = (list) => Math.round(list.reduce((s, o) => s + o.amount, 0) * 100) / 100;
  res.json({
    ok: true,
    totalCollected: sum(paid),
    collectedToday: sum(paid.filter((o) => new Date(o.paidAt || o.createdAt).toDateString() === today)),
    paidCount: paid.length,
    pendingCount: scoped(db.orders).filter((o) => o.status === 'PENDING').length,
    transactionCount: scoped(db.transactions).length,
  });
});

// 2. Check order / session status (poll this to know "paise aa gaye")
app.get('/api/orders/:orderId', (req, res) => {
  const db = readDb();
  if (expireOldOrders(db, ORDER_EXPIRY_MINUTES)) {
    writeDb(db);
  }

  const order = db.orders.find((o) => o.orderId === req.params.orderId);
  if (!order) {
    return res.status(404).json({ ok: false, error: 'Order not found' });
  }

  return res.json({
    ok: true,
    orderId: order.orderId,
    sessionId: order.sessionId || order.orderId,
    status: order.status,
    paid: order.status === 'PAID',
    latePayment: Boolean(order.latePayment),
    baseAmount: order.baseAmount ?? order.amount,
    amount: order.amount,
    expiresAt: order.expiresAt || null,
    paidAt: order.paidAt,
    transactionId: order.transactionId,
  });
});

// 3. Cancel an active payment session permanently
app.post('/api/orders/:orderId/cancel', (req, res) => {
  const db = readDb();
  const order = db.orders.find((o) => o.orderId === req.params.orderId);
  if (!order) {
    return res.status(404).json({ ok: false, error: 'Order not found' });
  }
  if (order.status === 'PAID') {
    return res.status(400).json({ ok: false, error: 'Order is already paid' });
  }

  order.status = 'CANCELLED';
  order.cancelledAt = new Date().toISOString();
  writeDb(db);

  return res.json({
    ok: true,
    orderId: order.orderId,
    sessionId: order.sessionId || order.orderId,
    status: 'CANCELLED',
  });
});

// 4. List recent orders (partner-wise filter)
app.get('/api/orders', requireAuth, (req, res) => {
  const db = readDb();
  if (expireOldOrders(db, ORDER_EXPIRY_MINUTES)) {
    writeDb(db);
  }
  const pid = scopedPartnerId(req);
  const orders = pid ? db.orders.filter((o) => (o.partnerId || 'master') === pid) : db.orders;
  res.json({ ok: true, orders: orders.slice(0, 50) });
});

// Shared credit processing for every source (notification / SMS).
// Dedupes by UTR so the same payment arriving via SMS + notification + email counts once.
async function processCredit(parsed, { packageName = '', source = 'notification' } = {}) {
  const db = readDb();
  expireOldOrders(db, ORDER_EXPIRY_MINUTES);

  if (parsed.utr && db.transactions.some((t) => t.utr === parsed.utr && t.matchedOrderId)) {
    return { matched: false, duplicate: true, orderId: null };
  }

  const txId = `TX_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const transaction = {
    txId,
    amount: parsed.amount,
    sender: parsed.sender,
    utr: parsed.utr,
    packageName,
    sourceApp: parsed.sourceApp || null,
    source,
    raw: parsed.raw,
    receivedAt: new Date().toISOString(),
    matchedOrderId: null,
  };

  const matchedOrder = matchOrderForTransaction(db, transaction);
  transaction.partnerId = matchedOrder?.partnerId || null;
  db.transactions.unshift(transaction);
  writeDb(db);

  if (matchedOrder) {
    // Fire merchant callback in background (retries inside); never blocks the phone webhook.
    firePaymentCallback(matchedOrder, transaction, callbackSecretFor(matchedOrder, db)).catch(() => {});
  }

  return {
    matched: Boolean(matchedOrder),
    latePayment: Boolean(matchedOrder?.latePayment),
    orderId: matchedOrder ? matchedOrder.orderId : null,
    transaction,
  };
}

// 4. Webhook for MacroDroid / Tasker / Android Notification Listener (any UPI app)
app.post('/api/webhook/notification', requireApiKey, async (req, res) => {
  const { title = '', text = '', packageName = '' } = req.body || {};

  let parsed = parseCreditMessage({ title, text, packageName });
  if (!parsed) parsed = await parseWithAI({ title, text });
  if (!parsed) {
    return res.status(200).json({ ok: true, matched: false, reason: 'Notification ignored (not an incoming credit)' });
  }
  return res.json({ ok: true, ...(await processCredit(parsed, { packageName, source: 'notification' })) });
});

// 5. SMS webhook — MacroDroid SMS trigger, "SMS Forwarder", Tasker, etc.
// Accepts many field names: {text|body|content|message|sms_body, from|sender|sms_from}
app.post('/api/webhook/sms', requireApiKey, async (req, res) => {
  const b = req.body || {};
  const text = b.text || b.body || b.content || b.message || b.sms_body || '';
  const sender = b.from || b.sender || b.sms_from || '';
  const title = b.title || sender;

  let parsed = parseCreditMessage({ title, text, sender });
  if (!parsed) parsed = await parseWithAI({ title, text });
  if (!parsed) {
    return res.status(200).json({ ok: true, matched: false, reason: 'SMS ignored (not an incoming credit)' });
  }
  return res.json({ ok: true, ...(await processCredit(parsed, { source: 'sms' })) });
});

// 5. List recent received transactions (partner-wise filter)
app.get('/api/transactions', requireAuth, (req, res) => {
  const db = readDb();
  const pid = scopedPartnerId(req);
  const txs = pid ? db.transactions.filter((t) => t.partnerId === pid) : db.transactions;
  res.json({ ok: true, transactions: txs.slice(0, 50) });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`XPAY Gateway running on http://0.0.0.0:${PORT}`);
  startEmailPoller({ expiryMinutes: ORDER_EXPIRY_MINUTES });
});
