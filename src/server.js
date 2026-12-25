import 'dotenv/config';
import crypto from 'node:crypto';
import cors from 'cors';
import express from 'express';
import QRCode from 'qrcode';
import { parseCreditMessage } from './parser.js';
import { parseWithAI } from './aiParser.js';
import { firePaymentCallback, fireEventCallback } from './callback.js';
import fs from 'node:fs';
import { hashPassword, verifyPassword, makeToken, verifyToken, totpSecret, verifyTotp, otpauthUrl } from './auth.js';
import { notifyPaymentPaid, notifyTelegram, notifySimple, sendEmail, sendSms } from './notify.js';
import { expireOldOrders, matchOrderForTransaction, readDb, writeDb, pruneOld } from './store.js';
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
let ORDER_EXPIRY_MINUTES = Number(process.env.ORDER_EXPIRY_MINUTES) || 5; // master settings se runtime badal sakta hai

app.use(cors());
app.use((req, res, next) => {
  if (req.url.startsWith('/api/v1/')) { req.url = req.url.replace('/api/v1', '/api'); res.set('X-Api-Version', '1'); }
  next();
});
app.use(express.json({ limit: '2mb' })); // QR image upload (base64) ke liye

// ---------- API request logs ----------
app.use((req, res, next) => {
  if (req.path.startsWith('/api/') && ['POST', 'PUT', 'DELETE'].includes(req.method)) {
    res.on('finish', () => {
      try {
        const db = readDb();
        db.apiLogs ||= [];
        db.apiLogs.unshift({
          id: `LOG_${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
          partnerId: authAccount(req)?.id || null, method: req.method, path: req.path,
          status: res.statusCode, ip: clientIp(req), at: new Date().toISOString(),
        });
        if (db.apiLogs.length > 800) db.apiLogs = db.apiLogs.slice(0, 800);
        writeDb(db);
      } catch {}
    });
  }
  next();
});


const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'admin@famgateway.local').toLowerCase();
const ADMIN_USERNAME = (process.env.ADMIN_USERNAME || '').trim().toLowerCase(); // vaikalpik master login id (jaise "Jaat")
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
// Render free jaisi hosts par disk reset hone par bhi default master login bana rahe,
// isliye built-in scrypt hash (plaintext password code me nahi hai). ADMIN_PASSWORD env
// set karte hi ye fallback band ho jata hai aur env wala password chalta hai.
const DEFAULT_MASTER_PASSWORD_HASH = '0223301f8ee6af2d0797abf273030c62:7c2e2eaa65f7bb9e2e3009a24daf1f59b8f10bbd31aa7d9affd414ffa7aa08da6af7e46cd959807553ee08cdf2b85f7d023873c515eeff65c2c44581ab05844b';
const DEFAULT_MASTER_USERNAME = 'jaat'; // login id: Jaat (case-insensitive)
function masterPasswordOk(db, password) {
  const stored = db?.masterSettings?.passwordHash;
  if (stored) return verifyPassword(password, stored);
  if (ADMIN_PASSWORD) return password === ADMIN_PASSWORD;
  return verifyPassword(password, DEFAULT_MASTER_PASSWORD_HASH);
}
if (!process.env.ADMIN_PASSWORD) {
  console.warn('WARNING: ADMIN_PASSWORD env set nahi hai — built-in default master login chalega. Production se pehle ADMIN_PASSWORD + AUTH_SECRET env set karo!');
}

// Global rate limiting (per IP): /api 600/min, login 20/min
const globalBuckets = new Map();
app.use((req, res, next) => {
  if (!req.path.startsWith('/api/')) return next();
  const isLogin = req.path.includes('/auth/login');
  const key = (isLogin ? 'login:' : 'api:') + clientIpOf(req);
  const now = Date.now();
  const arr = (globalBuckets.get(key) || []).filter((t) => now - t < 60000);
  const limit = isLogin ? 20 : 600;
  if (arr.length >= limit) return res.status(429).json({ ok: false, error: 'Too many requests — thodi der baad try karo' });
  arr.push(now);
  globalBuckets.set(key, arr);
  return next();
});
function clientIpOf(req) { return String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim(); }

// ---- Accounts: master (env API_KEY / admin email) + partners (db, apni apiKey + apna UPI) ----
const PERMISSION_KEYS = ['createOrder', 'qrUpload', 'settings', 'devices', 'refunds', 'settlementsView', 'tickets', 'apiKeys', 'twoFactor', 'disputes'];
function normalizePermissions(input) {
  const out = {};
  for (const k of PERMISSION_KEYS) out[k] = !(input && input[k] === false);
  return out;
}
function hasPermission(account, key) {
  if (!account || account.role === 'master') return true;
  const p = account.partner || (readDb().partners || []).find((x) => x.id === account.id);
  return normalizePermissions(p?.permissions)[key] !== false;
}
function requirePermission(key) {
  return (req, res, next) => {
    if (!hasPermission(req.account, key)) return res.status(403).json({ ok: false, error: `Tumhare account par "${key}" permission band hai (super admin se khulwao)` });
    return next();
  };
}

function partnerIsActive(p) {
  if (!p) return false;
  if (p.status) return p.status === 'active';
  return p.active !== false;
}

function findPartnerByApiKey(key) {
  if (!key) return null;
  const db = readDb();
  return (db.partners || []).find((p) => partnerIsActive(p) && p.apiKey === key) || null;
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
  const tokenData = verifyToken(bearer || req.headers['x-auth-token'] || req.query.token || '');
  if (tokenData) {
    if (tokenData.role === 'master') return { id: 'master', role: 'master', email: tokenData.email };
    if (tokenData.role === 'admin') {
      const dbA = readDb();
      const au = (dbA.adminUsers || []).find((x) => x.id === tokenData.sub && x.active !== false);
      if (au) return { id: au.id, role: 'admin', email: au.email, adminUser: au };
    }
    const db = readDb();
    const p = (db.partners || []).find((x) => x.id === tokenData.sub && partnerIsActive(x));
    if (p) return { id: p.id, role: 'partner', email: p.email, partner: p };
    if (tokenData.role === 'partner') return null; // partner deleted/deactivated
  }
  const deviceToken = req.headers['x-device-token'] || '';
  if (deviceToken) {
    const db = readDb();
    const dev = (db.devices || []).find((d) => d.revoked !== true && d.tokenHash === crypto.createHash('sha256').update(deviceToken).digest('hex'));
    if (dev) {
      if (dev.partnerId === 'master') return { id: 'master', role: 'master', email: ADMIN_EMAIL, device: dev };
      const p = (db.partners || []).find((x) => x.id === dev.partnerId);
      if (p && partnerIsActive(p)) return { id: p.id, role: 'partner', email: p.email, partner: p, device: dev };
    }
  }
  return accountFromApiKey(req.headers['x-api-key'] || req.query.apiKey || '');
}

function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
}

function requireAuth(req, res, next) {
  const account = authAccount(req);
  if (!account) {
    if (!API_KEY) { req.account = { id: 'master', role: 'master', email: ADMIN_EMAIL }; return next(); }
    return res.status(401).json({ ok: false, error: 'Invalid or missing x-api-key / login token' });
  }
  // Merchant IP whitelist (partner ne set ki ho to)
  if (account.role === 'partner') {
    const p = account.partner || (readDb().partners || []).find((x) => x.id === account.id);
    const allowed = String(p?.allowedIps || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (allowed.length && !allowed.includes(clientIp(req))) {
      return res.status(403).json({ ok: false, error: 'Ye IP is merchant ke liye allowed nahi hai' });
    }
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
      legalName: p.legalName || '',
      callbackUrl: p.callbackUrl || null,
      qrImage: p.qrImage || null,
      useUploadedQr: Boolean(p.useUploadedQr),
      brandName: p.brandName || p.businessName || p.name || '',
      primaryColor: p.primaryColor || '#4f46e5',
      secondaryColor: p.secondaryColor || '#9333ea',
      logoImage: p.logoImage || null,
      supportEmail: p.supportEmail || '',
      supportPhone: p.supportPhone || '',
      customDomain: p.customDomain || '',
      allowedIps: p.allowedIps || '',
      commissionPercent: Number(p.commissionPercent) || 0,
      fixedFee: Number(p.fixedFee) || 0,
      dailyLimit: p.dailyLimit ? Number(p.dailyLimit) : null,
      monthlyLimit: p.monthlyLimit ? Number(p.monthlyLimit) : null,
      permissions: normalizePermissions(p.permissions),
      consent: p.consent || null,
      notifyPrefs: { telegram: !(p.notifyPrefs && p.notifyPrefs.telegram === false), email: !(p.notifyPrefs && p.notifyPrefs.email === false), sms: !(p.notifyPrefs && p.notifyPrefs.sms === false) },
      pspProvider: p.pspProvider || '', pspAccountRef: p.pspAccountRef || '', pspMode: p.pspMode || 'disabled',
      telegramChatId: p.telegramChatId || '', footerText: p.footerText || '', welcomeText: p.welcomeText || '',
      upiAccounts: Array.isArray(p.upiAccounts) ? p.upiAccounts : [],
      settlementCycle: p.settlementCycle || 'manual', autoSettle: Boolean(p.autoSettle),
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
    brandName: m.brandName || BUSINESS_NAME,
    primaryColor: m.primaryColor || '#4f46e5',
    secondaryColor: m.secondaryColor || '#9333ea',
    logoImage: m.logoImage || null,
    supportEmail: m.supportEmail || '',
    supportPhone: m.supportPhone || '',
    customDomain: m.customDomain || '',
    allowedIps: m.allowedIps || '',
    commissionPercent: Number(m.commissionPercent) || 0,
    fixedFee: Number(m.fixedFee) || 0,
    dailyLimit: m.dailyLimit ? Number(m.dailyLimit) : null,
    monthlyLimit: m.monthlyLimit ? Number(m.monthlyLimit) : null,
    permissions: normalizePermissions(null),
    notifyPrefs: { telegram: !(m.notifyPrefs && m.notifyPrefs.telegram === false), email: !(m.notifyPrefs && m.notifyPrefs.email === false), sms: !(m.notifyPrefs && m.notifyPrefs.sms === false) },
    pspProvider: m.pspProvider || '', pspAccountRef: m.pspAccountRef || '', pspMode: m.pspMode || 'disabled',
    telegramChatId: m.telegramChatId || '', footerText: m.footerText || '', welcomeText: m.welcomeText || '',
    upiAccounts: Array.isArray(m.upiAccounts) ? m.upiAccounts : [],
    settlementCycle: m.settlementCycle || 'manual', autoSettle: Boolean(m.autoSettle),
    orderExpiryMinutes: ORDER_EXPIRY_MINUTES,
  };
}

function requireAdminPerm(perm) {
  const perms = Array.isArray(perm) ? perm : [perm];
  return (req, res, next) => {
    const a = req.account;
    if (a?.role === 'master') return next();
    if (a?.role === 'admin' && perms.some((x) => (a.adminUser?.permissions || []).includes(x))) return next();
    return res.status(403).json({ ok: false, error: 'Is kaam ki permission nahi hai (role/permissions check karo)' });
  };
}

function callbackSecretFor(order, db) {
  if (process.env.WEBHOOK_SECRET) return process.env.WEBHOOK_SECRET;
  const p = (db.partners || []).find((x) => x.id === order.partnerId);
  return p?.apiSecret || p?.apiKey || API_KEY || '';
}

function publicPartner(p) {
  const { passwordHash, qrImage, logoImage, kycDocImage, totpSecret: _t, ...rest } = p;
  return { ...rest, hasLogo: Boolean(logoImage), hasKycDoc: Boolean(kycDocImage), totpEnabled: Boolean(p.totpEnabled) };
}

function logAudit(db, account, action, detail = '') {
  db.auditLogs ||= [];
  db.auditLogs.unshift({ id: `AUD_${crypto.randomBytes(4).toString('hex').toUpperCase()}`, actor: account?.email || 'unknown', role: account?.role || '', action, detail: String(detail).slice(0, 300), at: new Date().toISOString() });
  if (db.auditLogs.length > 500) db.auditLogs = db.auditLogs.slice(0, 500);
}

function recordLogin(db, email, ip, success) {
  db.loginHistory ||= [];
  db.loginHistory.unshift({ id: `LOG_${crypto.randomBytes(4).toString('hex').toUpperCase()}`, email, ip: ip || '', success: Boolean(success), at: new Date().toISOString() });
  if (db.loginHistory.length > 500) db.loginHistory = db.loginHistory.slice(0, 500);
}

function addEvidence(db, { partnerId, orderId, source, amount, utr, sender, status, raw }) {
  db.evidence ||= [];
  db.evidence.unshift({
    id: `EVD_${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    partnerId: partnerId || null, orderId: orderId || null, source, amount, utr: utr || null,
    sender: sender || null, status, raw: String(raw || '').slice(0, 400), receivedAt: new Date().toISOString(),
  });
  if (db.evidence.length > 1000) db.evidence = db.evidence.slice(0, 1000);
}

function merchantBalance(db, pid) {
  return Math.round((db.ledger || []).filter((e) => (e.partnerId || 'master') === pid).reduce((s, e) => s + e.amount, 0) * 100) / 100;
}

function addAlert(db, { type, partnerId, ref, detail }) {
  db.alerts ||= [];
  db.alerts.unshift({
    id: `ALR_${crypto.randomBytes(4).toString('hex').toUpperCase()}`, type,
    partnerId: partnerId || null, ref: ref || null, detail: String(detail).slice(0, 300),
    read: false, at: new Date().toISOString(),
  });
  if (db.alerts.length > 500) db.alerts = db.alerts.slice(0, 500);
  notifySimple('🚨 <b>XPAY Suspicious Alert</b>', [`Type: ${type}`, ref ? `Ref: ${ref}` : null, String(detail).slice(0, 200)]).catch(() => {});
}

function flagSuspicious(db, order, reason) {
  order.suspicious = true;
  if (!order.bankConfirmed) order.txStatus = 'MANUAL_REVIEW';
  order.suspiciousReasons = [...new Set([...(order.suspiciousReasons || []), reason])];
  addAlert(db, { type: 'SUSPICIOUS_ORDER', partnerId: order.partnerId || 'master', ref: order.orderId, detail: `${reason} · ₹${order.amount}` });
}

function alertBoth(title, lines, email) {
  notifyTelegram(`${title}\n${(lines || []).filter(Boolean).join('\n')}`).catch(() => {});
  if (email) sendEmail({ to: email, subject: title.replace(/<[^>]+>/g, ''), text: (lines || []).filter(Boolean).join('\n') }).catch(() => {});
}
function partnerEmail(db, partnerId) {
  const p = (db.partners || []).find((x) => x.id === partnerId);
  return p?.email || ADMIN_EMAIL;
}

function scopedList(req, list, pidField = 'partnerId') {
  const pid = scopedPartnerId(req);
  return pid ? list.filter((x) => (x[pidField] || 'master') === pid) : list;
}

const rateBuckets = new Map();
const sseClients = new Set();
function broadcastEvent(data) {
  const line = `data: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) { try { res.write(line); } catch {} }
}

function csvEscape(v) {
  const str = String(v ?? '');
  return /[",\n]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
}
function toCsv(rows, cols) {
  return [cols.join(','), ...rows.map((r) => cols.map((c) => csvEscape(r[c])).join(','))].join('\n');
}

app.get('/demo', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'demo.html')));
// Hosted checkout page (BharatPe-style): /pay/:orderId
app.get('/pay/:orderId', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'pay.html')));
app.get('/admin', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'admin.html')));
app.get('/docs', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'docs.html')));
app.get('/merchant', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'merchant.html')));

// Public config for the hosted pay page. ?orderId= dene par us order ke partner ki
// UPI ID / business name aayega (partner-wise QR/UPI alag-alag).
app.get('/api/config', (req, res) => {
  const db = readDb();
  if (req.query.orderId) {
    const order = db.orders.find((o) => o.orderId === req.query.orderId);
    if (order) {
      const settings = accountSettings({ role: order.partnerId === 'master' ? 'master' : 'partner', id: order.partnerId }, db);
      return res.json({ ok: true, businessName: settings.businessName, merchantName: settings.merchantName, upiId: settings.upiId, orderId: order.orderId, amount: order.amount, uploadedQr: Boolean(settings.useUploadedQr && settings.qrImage), brandName: settings.brandName, primaryColor: settings.primaryColor, secondaryColor: settings.secondaryColor, logoImage: settings.logoImage || null, supportEmail: settings.supportEmail, supportPhone: settings.supportPhone, footerText: settings.footerText, welcomeText: settings.welcomeText, upiId: (new URLSearchParams((order.upiLink || '').split('?')[1] || '').get('pa') || settings.upiId) });
    }
  }
  res.json({ ok: true, businessName: BUSINESS_NAME, merchantName: MERCHANT_NAME, upiId: UPI_ID });
});

// ---- Email login ----
app.post('/api/auth/login', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!email || !password) return res.status(400).json({ ok: false, error: 'email aur password chahiye' });
  { // lockout: pichhle 15 min me 5 galat login = 15 min tak band
    const dbL = readDb();
    const since = Date.now() - 15 * 60 * 1000;
    const fails = (dbL.loginHistory || []).filter((l) => l.email === email && !l.success && new Date(l.at).getTime() > since);
    const lastOk = (dbL.loginHistory || []).find((l) => l.email === email && l.success);
    const failsAfterOk = lastOk ? fails.filter((l) => new Date(l.at) > new Date(lastOk.at)) : fails;
    if (failsAfterOk.length >= 5) return res.status(429).json({ ok: false, error: 'Bahut galat login try — account 15 minute ke liye lock hai. Baad me try karo.' });
  }

  const db0 = readDb();
  const masterHashOk = masterPasswordOk(db0, password);
  const masterIds = [ADMIN_EMAIL, ADMIN_USERNAME, DEFAULT_MASTER_USERNAME, db0.masterSettings?.username].filter(Boolean);
  if (masterIds.includes(email) && masterHashOk) {
    if (db0.masterSettings?.totpEnabled && db0.masterSettings?.totpSecret) {
      const tempToken = makeToken({ sub: 'master', role: 'master-totp', email });
      return res.json({ ok: true, requiresTotp: true, tempToken });
    }
    recordLogin(db0, email, clientIp(req), true); writeDb(db0);
    const token = makeToken({ sub: 'master', role: 'master', email });
    return res.json({ ok: true, token, account: { id: 'master', role: 'master', email, name: 'Master Admin' } });
  }

  const db = readDb();
  const au = (db.adminUsers || []).find((x) => x.email?.toLowerCase() === email && x.active !== false);
  if (au && verifyPassword(password, au.passwordHash)) {
    recordLogin(db, email, clientIp(req), true); writeDb(db);
    const token = makeToken({ sub: au.id, role: 'admin', email: au.email });
    return res.json({ ok: true, token, account: { id: au.id, role: 'admin', email: au.email, name: au.name || au.email, adminRole: au.role, permissions: au.permissions || [] } });
  }
  const p = (db.partners || []).find((x) => x.email?.toLowerCase() === email && partnerIsActive(x));
  if (p && verifyPassword(password, p.passwordHash)) {
    if (p.totpEnabled && p.totpSecret) {
      const tempToken = makeToken({ sub: p.id, role: 'partner-totp', email: p.email });
      return res.json({ ok: true, requiresTotp: true, tempToken });
    }
    recordLogin(db, p.email, clientIp(req), true); writeDb(db);
    const token = makeToken({ sub: p.id, role: 'partner', email: p.email });
    return res.json({ ok: true, token, account: { id: p.id, role: 'partner', email: p.email, name: p.name, businessName: p.businessName || p.name } });
  }
  { const dbF = readDb(); recordLogin(dbF, email, clientIp(req), false); writeDb(dbF); }
  return res.status(401).json({ ok: false, error: 'Email ya password galat hai' });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  const db = readDb();
  const { qrImage, ...settings } = accountSettings(req.account, db);
  res.json({ ok: true, account: { id: req.account.id, role: req.account.role, email: req.account.email, username: req.account.role === 'master' ? (db.masterSettings?.username || ADMIN_USERNAME || DEFAULT_MASTER_USERNAME) : undefined }, settings: { ...settings, hasQrImage: Boolean(qrImage) } });
});

app.post('/api/auth/refresh', requireAuth, (req, res) => {
  if (req.account.role === 'admin') {
    return res.json({ ok: true, token: makeToken({ sub: req.account.id, role: 'admin', email: req.account.email }) });
  }
  const role = req.account.role === 'master' ? 'master' : 'partner';
  res.json({ ok: true, token: makeToken({ sub: req.account.id, role, email: req.account.email }) });
});

// ---- Apni settings: UPI ID (QR isi se banta hai), business/merchant name, callback URL ----
app.get('/api/settings', requireAuth, (req, res) => {
  res.json({ ok: true, settings: accountSettings(req.account, readDb()) });
});

app.put('/api/settings', requireAuth, requirePermission('settings'), (req, res) => {
  const { upiId, merchantName, businessName, callbackUrl, qrImage, useUploadedQr, brandName, primaryColor, secondaryColor, logoImage, supportEmail, supportPhone, customDomain, allowedIps, commissionPercent, fixedFee, dailyLimit, monthlyLimit } = req.body || {};
  if (primaryColor !== undefined && !/^#[0-9a-fA-F]{6}$/.test(String(primaryColor))) return res.status(400).json({ ok: false, error: 'primaryColor sahi hex dalo (#4f46e5 jaise)' });
  if (secondaryColor !== undefined && !/^#[0-9a-fA-F]{6}$/.test(String(secondaryColor))) return res.status(400).json({ ok: false, error: 'secondaryColor sahi hex dalo' });
  if (logoImage !== undefined && logoImage !== null && !(/^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(String(logoImage)) && String(logoImage).length < 900000)) {
    return res.status(400).json({ ok: false, error: 'Logo image sahi nahi hai (PNG/JPG, 500KB se kam)' });
  }
  if ((qrImage !== undefined && qrImage !== null) || (logoImage !== undefined && logoImage !== null)) {
    if (!hasPermission(req.account, 'qrUpload')) return res.status(403).json({ ok: false, error: 'QR/Logo upload permission band hai (super admin se khulwao)' });
  }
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
  if (brandName !== undefined) patch.brandName = String(brandName).trim();
  if (primaryColor !== undefined) patch.primaryColor = String(primaryColor);
  if (secondaryColor !== undefined) patch.secondaryColor = String(secondaryColor);
  if (logoImage !== undefined) patch.logoImage = logoImage || null;
  if (supportEmail !== undefined) patch.supportEmail = String(supportEmail).trim();
  if (supportPhone !== undefined) patch.supportPhone = String(supportPhone).trim();
  if (customDomain !== undefined) patch.customDomain = String(customDomain).trim();
  if (allowedIps !== undefined) patch.allowedIps = String(allowedIps).trim();
  if (req.body?.notifyPrefs !== undefined) patch.notifyPrefs = { telegram: req.body.notifyPrefs?.telegram !== false, email: req.body.notifyPrefs?.email !== false, sms: req.body.notifyPrefs?.sms !== false };
  if (req.body?.pspProvider !== undefined) patch.pspProvider = String(req.body.pspProvider).trim();
  if (req.body?.pspAccountRef !== undefined) patch.pspAccountRef = String(req.body.pspAccountRef).trim();
  if (req.body?.pspMode !== undefined && ['disabled', 'test', 'live'].includes(String(req.body.pspMode))) patch.pspMode = String(req.body.pspMode);
  if (req.body?.settlementCycle !== undefined && ['manual', 'T+0', 'T+1'].includes(String(req.body.settlementCycle))) patch.settlementCycle = String(req.body.settlementCycle);
  if (req.body?.phone !== undefined) patch.phone = String(req.body.phone).trim();
  if (req.body?.consent !== undefined && req.body.consent && typeof req.body.consent === 'object') {
    patch.consent = {
      termsVersion: '1.0', termsAcceptedAt: new Date().toISOString(),
      smsEvidence: req.body.consent.smsEvidence !== false,
      notificationEvidence: req.body.consent.notificationEvidence !== false,
      emailSync: req.body.consent.emailSync !== false,
    };
  }
  if (req.body?.legalName !== undefined) patch.legalName = String(req.body.legalName).trim();
  if (req.body?.lowBalanceThreshold !== undefined) patch.lowBalanceThreshold = Number(req.body.lowBalanceThreshold) || 0;
  if (req.body?.telegramChatId !== undefined) patch.telegramChatId = String(req.body.telegramChatId).trim();
  if (req.body?.footerText !== undefined) patch.footerText = String(req.body.footerText).trim();
  if (req.body?.welcomeText !== undefined) patch.welcomeText = String(req.body.welcomeText).trim();
  if (req.body?.upiAccounts !== undefined) {
    const list = Array.isArray(req.body.upiAccounts) ? req.body.upiAccounts.slice(0, 10) : null;
    if (!list) return res.status(400).json({ ok: false, error: 'upiAccounts array hona chahiye' });
    const cleaned = [];
    for (const a of list) {
      const upiId = String(a?.upiId || '').trim();
      if (!/^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(upiId)) return res.status(400).json({ ok: false, error: 'Har UPI account ka sahi UPI ID dalo' });
      cleaned.push({ id: a.id && String(a.id).startsWith('UPA_') ? String(a.id) : `UPA_${crypto.randomBytes(3).toString('hex').toUpperCase()}`, label: String(a.label || upiId).slice(0, 40), upiId, active: a.active !== false });
    }
    patch.upiAccounts = cleaned;
  }
  if (req.body?.autoSettle !== undefined) patch.autoSettle = Boolean(req.body.autoSettle);
  if (req.account.role === 'master' && req.body?.orderExpiryMinutes !== undefined) {
    const mins = Math.min(120, Math.max(1, Number(req.body.orderExpiryMinutes) || 5));
    patch.orderExpiryMinutes = mins;
    ORDER_EXPIRY_MINUTES = mins;
  }
  if (req.account.role === 'master') {
    if (commissionPercent !== undefined) patch.commissionPercent = Number(commissionPercent) || 0;
    if (fixedFee !== undefined) patch.fixedFee = Number(fixedFee) || 0;
    if (dailyLimit !== undefined) patch.dailyLimit = dailyLimit ? Number(dailyLimit) : null;
    if (monthlyLimit !== undefined) patch.monthlyLimit = monthlyLimit ? Number(monthlyLimit) : null;
  }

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
  const { name, email, password, upiId = '', merchantName = '', businessName = '', callbackUrl = '', commissionPercent = 0, fixedFee = 0, dailyLimit = null, monthlyLimit = null, brandName = '', primaryColor = '#4f46e5', secondaryColor = '#9333ea', allowedIps = '', status = 'active', permissions = null, pan = '', gstin = '', bankLast4 = '', ifsc = '', kycStatus = 'pending', plan = 'free', planPrice = 0, supportEmail = '', supportPhone = '', customDomain = '' } = req.body || {};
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
    apiSecret: crypto.randomBytes(32).toString('hex'),
    upiId: String(upiId || ''), merchantName: String(merchantName || ''),
    businessName: String(businessName || name), callbackUrl: String(callbackUrl || '') || null,
    commissionPercent: Number(commissionPercent) || 0, fixedFee: Number(fixedFee) || 0,
    dailyLimit: dailyLimit ? Number(dailyLimit) : null, monthlyLimit: monthlyLimit ? Number(monthlyLimit) : null,
    brandName: String(brandName || businessName || name), primaryColor: String(primaryColor || '#4f46e5'),
    secondaryColor: String(secondaryColor || '#9333ea'), allowedIps: String(allowedIps || ''),
    permissions: normalizePermissions(permissions),
    consent: { termsVersion: '1.0', termsAcceptedAt: new Date().toISOString(), smsEvidence: true, notificationEvidence: true, emailSync: true },
    pan: String(pan || ''), gstin: String(gstin || ''), bankLast4: String(bankLast4 || ''), ifsc: String(ifsc || ''),
    kycStatus: ['pending', 'verified', 'rejected'].includes(kycStatus) ? kycStatus : 'pending',
    plan: String(plan || 'free'), planPrice: Number(planPrice) || 0, planExpiresAt: null,
    supportEmail: String(supportEmail || ''), supportPhone: String(supportPhone || ''), customDomain: String(customDomain || ''),
    status: ['pending', 'active', 'suspended', 'rejected'].includes(status) ? status : 'active',
    active: status !== 'suspended', createdAt: new Date().toISOString(),
  };
  db.partners.push(partner);
  logAudit(db, req.account, 'MERCHANT_CREATED', `${partner.id} ${partner.email}`);
  writeDb(db);
  return res.status(201).json({ ok: true, partner: publicPartner(partner), note: 'apiKey abhi copy karlo — partner ko website me lagani hai' });
});

app.put('/api/partners/:id', requireMaster, (req, res) => {
  const db = readDb();
  const p = (db.partners || []).find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ ok: false, error: 'Partner nahi mila' });
  const { name, upiId, merchantName, businessName, callbackUrl, active, password, status, commissionPercent, fixedFee, dailyLimit, monthlyLimit, brandName, primaryColor, secondaryColor, allowedIps, apiSecret, permissions, pan, gstin, bankLast4, ifsc, kycStatus, plan, planPrice, supportEmail, supportPhone, customDomain, settlementCycle, autoSettle, kycDocImage, pspProvider, pspAccountRef, pspMode, logoImage } = req.body || {};
  if (name !== undefined) p.name = String(name);
  if (upiId !== undefined) p.upiId = String(upiId);
  if (merchantName !== undefined) p.merchantName = String(merchantName);
  if (businessName !== undefined) p.businessName = String(businessName);
  if (callbackUrl !== undefined) p.callbackUrl = String(callbackUrl || '') || null;
  if (active !== undefined) { p.active = Boolean(active); p.status = active ? 'active' : 'suspended'; }
  if (status !== undefined && ['pending', 'active', 'suspended', 'rejected'].includes(status)) { p.status = status; p.active = status === 'active'; }
  if (commissionPercent !== undefined) p.commissionPercent = Number(commissionPercent) || 0;
  if (fixedFee !== undefined) p.fixedFee = Number(fixedFee) || 0;
  if (dailyLimit !== undefined) p.dailyLimit = dailyLimit ? Number(dailyLimit) : null;
  if (monthlyLimit !== undefined) p.monthlyLimit = monthlyLimit ? Number(monthlyLimit) : null;
  if (brandName !== undefined) p.brandName = String(brandName);
  if (primaryColor !== undefined) p.primaryColor = String(primaryColor);
  if (secondaryColor !== undefined) p.secondaryColor = String(secondaryColor);
  if (allowedIps !== undefined) p.allowedIps = String(allowedIps);
  if (apiSecret === 'regenerate') p.apiSecret = crypto.randomBytes(32).toString('hex');
  if (permissions !== undefined) p.permissions = normalizePermissions(permissions);
  if (pan !== undefined) p.pan = String(pan);
  if (gstin !== undefined) p.gstin = String(gstin);
  if (bankLast4 !== undefined) p.bankLast4 = String(bankLast4);
  if (ifsc !== undefined) p.ifsc = String(ifsc);
  if (kycStatus !== undefined && ['pending', 'verified', 'rejected'].includes(kycStatus)) p.kycStatus = kycStatus;
  if (plan !== undefined) p.plan = String(plan);
  if (planPrice !== undefined) p.planPrice = Number(planPrice) || 0;
  if (supportEmail !== undefined) p.supportEmail = String(supportEmail);
  if (supportPhone !== undefined) p.supportPhone = String(supportPhone);
  if (customDomain !== undefined) p.customDomain = String(customDomain);
  if (settlementCycle !== undefined && ['manual', 'T+0', 'T+1'].includes(String(settlementCycle))) p.settlementCycle = String(settlementCycle);
  if (autoSettle !== undefined) p.autoSettle = Boolean(autoSettle);
  if (pspProvider !== undefined) p.pspProvider = String(pspProvider);
  if (pspAccountRef !== undefined) p.pspAccountRef = String(pspAccountRef);
  if (pspMode !== undefined && ['disabled', 'test', 'live'].includes(String(pspMode))) p.pspMode = String(pspMode);
  if (logoImage !== undefined) {
    if (logoImage !== null && !(/^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(String(logoImage)) && String(logoImage).length < 900000)) {
      return res.status(400).json({ ok: false, error: 'Logo image sahi nahi (PNG/JPG 500KB se kam)' });
    }
    p.logoImage = logoImage || null;
  }
  if (kycDocImage !== undefined) {
    if (kycDocImage !== null && !(/^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(String(kycDocImage)) && String(kycDocImage).length < 900000)) {
      return res.status(400).json({ ok: false, error: 'KYC document image sahi nahi (PNG/JPG 500KB se kam)' });
    }
    p.kycDocImage = kycDocImage || null;
  }
  if (password) p.passwordHash = hashPassword(password);
  logAudit(db, req.account, 'MERCHANT_UPDATED', `${p.id} ${p.email}`);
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
app.post('/api/orders', requireAuth, requirePermission('createOrder'), (req, res) => {
  const { amount, note = '', metadata = {}, uniquePaise = true, deviceId = null, merchantOrderId = null, callbackUrl = null, upiAccountId = null, expiryMinutes: reqExpiryMinutes = null } = req.body || {};
  const parsedAmount = Number(amount);

  if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    return res.status(400).json({ ok: false, error: 'Valid positive amount is required' });
  }
  if (parsedAmount > 10000000) return res.status(400).json({ ok: false, error: 'Amount zyada hai (max 1,00,00,000)' });
  if (callbackUrl) {
    try { const u = new URL(callbackUrl); if (!['http:', 'https:'].includes(u.protocol)) throw new Error('bad protocol'); }
    catch { return res.status(400).json({ ok: false, error: 'callbackUrl sahi URL nahi hai (https://… format me dalo)' }); }
  }
  if (merchantOrderId !== null && merchantOrderId !== undefined && String(merchantOrderId).length > 64) {
    return res.status(400).json({ ok: false, error: 'merchantOrderId 64 character se lamba nahi ho sakta' });
  }
  if (metadata !== null && typeof metadata === 'object' && JSON.stringify(metadata).length > 4000) {
    return res.status(400).json({ ok: false, error: 'metadata bahut bada hai (max 4KB)' });
  }

  const db = readDb();
  expireOldOrders(db, ORDER_EXPIRY_MINUTES);

  const settings = accountSettings(req.account, db);
  const partnerId = req.account.id;

  // Rate limit: 60 orders / minute / account
  const rlKey = partnerId + ':' + clientIp(req);
  const rlNow = Date.now();
  rateBuckets.set(rlKey, (rateBuckets.get(rlKey) || []).filter((t) => rlNow - t < 60000));
  if (rateBuckets.get(rlKey).length >= 60) {
    return res.status(429).json({ ok: false, error: 'Rate limit: 1 minute me max 60 orders. Thoda ruk ke try karo.' });
  }
  rateBuckets.get(rlKey).push(rlNow);

  // Merchant collection limits (partner ne set ki ho to)
  if (settings.dailyLimit || settings.monthlyLimit) {
    const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
    const startOfMonth = new Date(startOfDay.getFullYear(), startOfDay.getMonth(), 1);
    const mine = db.orders.filter((o) => (o.partnerId || 'master') === partnerId && o.status === 'PAID');
    const sumSince = (from) => mine.filter((o) => new Date(o.paidAt || o.createdAt) >= from).reduce((a, o) => a + o.amount, 0);
    if (settings.dailyLimit && sumSince(startOfDay) + parsedAmount > settings.dailyLimit) {
      return res.status(400).json({ ok: false, error: 'Aaj ki merchant limit khatam (dailyLimit cross hoga)' });
    }
    if (settings.monthlyLimit && sumSince(startOfMonth) + parsedAmount > settings.monthlyLimit) {
      return res.status(400).json({ ok: false, error: 'Is mahine ki merchant limit khatam (monthlyLimit cross hoga)' });
    }
  }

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
  const expiryMins = reqExpiryMinutes ? Math.min(120, Math.max(1, Number(reqExpiryMinutes) || ORDER_EXPIRY_MINUTES)) : ORDER_EXPIRY_MINUTES;
  const expiresAt = new Date(createdAtMs + expiryMins * 60 * 1000).toISOString();

  // Always embed orderId in the UPI note so the credit can be matched by session ID,
  // even when the caller passes a custom note.
  const tn = note ? `${note} ${orderId}`.slice(0, 80) : orderId;

  // Multiple UPI routing: explicit account, warna aaj sabse kam use hua active account
  let chosenAccount = null;
  const _activeAccounts = (settings.upiAccounts || []).filter((a) => a.active !== false && a.upiId);
  if (_activeAccounts.length) {
    chosenAccount = _activeAccounts.find((a) => a.id === upiAccountId) || null;
    if (!chosenAccount) {
      const _todayStr = new Date().toDateString();
      let best = null, bestCount = Infinity;
      for (const a of _activeAccounts) {
        const c = db.orders.filter((o) => (o.partnerId || 'master') === partnerId && o.upiAccountId === a.id && new Date(o.createdAt).toDateString() === _todayStr).length;
        if (c < bestCount) { bestCount = c; best = a; }
      }
      chosenAccount = best;
    }
  }
  const payUpiId = chosenAccount?.upiId || settings.upiId;

  const upiParams = new URLSearchParams({
    pa: payUpiId,
    pn: settings.merchantName,
    am: finalAmount.toFixed(2),
    cu: 'INR',
    tn,
  });

  const order = {
    orderId,
    sessionId: orderId,
    partnerId,
    upiAccountId: chosenAccount?.id || null,
    upiIdUsed: payUpiId,
    merchantOrderId: merchantOrderId || null,
    callbackUrl: callbackUrl || settings.callbackUrl || null,
    deviceId,
    baseAmount,
    amount: finalAmount,
    note: tn,
    metadata,
    status: 'PENDING',
    txStatus: 'PENDING',
    verificationStatus: 'CREATED',
    latePayment: false,
    upiLink: `upi://pay?${upiParams.toString()}`,
    createdAt: new Date(createdAtMs).toISOString(),
    expiresAt,
    expiryMinutes: expiryMins,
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
  const now = new Date();
  const today = now.toDateString();
  const sum = (list) => Math.round(list.reduce((s, o) => s + o.amount, 0) * 100) / 100;
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const allScoped = scoped(db.orders);
  res.json({
    ok: true,
    totalCollected: sum(paid),
    collectedToday: sum(paid.filter((o) => new Date(o.paidAt || o.createdAt).toDateString() === today)),
    collectedMonth: sum(paid.filter((o) => new Date(o.paidAt || o.createdAt) >= monthStart)),
    paidCount: paid.length,
    pendingCount: allScoped.filter((o) => o.status === 'PENDING').length,
    failedCount: allScoped.filter((o) => o.status === 'EXPIRED' || o.status === 'CANCELLED' || o.status === 'FAILED').length,
    totalTransactions: allScoped.length,
    successRate: allScoped.length ? Math.round((paid.length / allScoped.length) * 1000) / 10 : 0,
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
    txStatus: order.txStatus || (order.status === 'PAID' ? (order.bankConfirmed ? 'SUCCESS' : 'EVIDENCE_RECEIVED') : order.status === 'EXPIRED' ? 'EXPIRED' : order.status === 'CANCELLED' ? 'FAILED' : 'PENDING'),
    paid: order.status === 'PAID',
    latePayment: Boolean(order.latePayment),
    baseAmount: order.baseAmount ?? order.amount,
    amount: order.amount,
    expiresAt: order.expiresAt || null,
    createdAt: order.createdAt || null,
    paidAt: order.paidAt,
    transactionId: order.transactionId,
    utr: order.utr || order.bankUtr || null,
    merchantOrderId: order.merchantOrderId || null,
    partnerId: order.partnerId || 'master',
    paymentMethod: 'UPI',
    verificationStatus: order.verificationStatus || null,
    evidenceStrength: order.evidenceStrength || null,
    suspicious: Boolean(order.suspicious),
    suspiciousReasons: order.suspiciousReasons || [],
    bankConfirmed: Boolean(order.bankConfirmed),
    feeCharged: order.feeCharged ?? null,
    refundedAmount: order.refundedAmount || 0,
    latePayment: Boolean(order.latePayment),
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
  order.txStatus = 'FAILED';
  order.cancelledAt = new Date().toISOString();
  writeDb(db);

  return res.json({
    ok: true,
    orderId: order.orderId,
    sessionId: order.sessionId || order.orderId,
    status: 'CANCELLED',
  });
});

function applyTxFilters(list, req) {
  const q = req.query;
  let out = list;
  if (q.search) {
    const needle = String(q.search).toLowerCase();
    out = out.filter((x) => [x.orderId, x.merchantOrderId, x.transactionId, x.utr, x.txId].some((v) => String(v || '').toLowerCase().includes(needle)));
  }
  if (q.from) { const t = new Date(q.from); if (!isNaN(t)) out = out.filter((x) => new Date(x.createdAt || x.receivedAt) >= t); }
  if (q.to) { const t = new Date(q.to); t.setHours(23, 59, 59, 999); if (!isNaN(t)) out = out.filter((x) => new Date(x.createdAt || x.receivedAt) <= t); }
  if (q.minAmount) out = out.filter((x) => Number(x.amount) >= Number(q.minAmount));
  if (q.maxAmount) out = out.filter((x) => Number(x.amount) <= Number(q.maxAmount));
  if (q.status) out = out.filter((x) => x.status === String(q.status).toUpperCase());
  return out;
}

// 4. List recent orders (partner-wise + search/date/amount filters)
app.get('/api/orders', requireAuth, (req, res) => {
  const db = readDb();
  if (expireOldOrders(db, ORDER_EXPIRY_MINUTES)) {
    writeDb(db);
  }
  const pid = scopedPartnerId(req);
  let orders = pid ? db.orders.filter((o) => (o.partnerId || 'master') === pid) : db.orders;
  orders = applyTxFilters(orders, req);
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  res.json({ ok: true, orders: orders.slice(0, limit) });
});

// Shared credit processing for every source (notification / SMS).
// Dedupes by UTR so the same payment arriving via SMS + notification + email counts once.
async function processCredit(parsed, { packageName = '', source = 'notification', timestamp = null } = {}) {
  const db = readDb();
  expireOldOrders(db, ORDER_EXPIRY_MINUTES);

  if (parsed.utr && db.transactions.some((t) => t.utr === parsed.utr && t.matchedOrderId)) {
    addEvidence(db, { source, amount: parsed.amount, utr: parsed.utr, sender: parsed.sender, status: 'DUPLICATE', raw: parsed.raw });
    { const hourAgo = Date.now() - 60 * 60 * 1000;
      const dupCount = (db.evidence || []).filter((e) => e.status === 'DUPLICATE' && new Date(e.receivedAt).getTime() > hourAgo).length;
      if (dupCount >= 3) addAlert(db, { type: 'DUPLICATE_UTR_BURST', detail: `1 ghante me ${dupCount} duplicate UTR attempts` }); }
    writeDb(db);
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
    receivedAt: timestamp && !isNaN(timestamp) ? new Date(timestamp).toISOString() : new Date().toISOString(),
    matchedOrderId: null,
  };

  const matchedOrder = matchOrderForTransaction(db, transaction);
  transaction.partnerId = matchedOrder?.partnerId || null;
  db.transactions.unshift(transaction);
  writeDb(db);

  if (matchedOrder) {
    const settings = accountSettings({ role: matchedOrder.partnerId === 'master' ? 'master' : 'partner', id: matchedOrder.partnerId }, db);
    const bigThreshold = Number(process.env.SUSPICIOUS_AMOUNT) || 50000;
    if (matchedOrder.amount >= bigThreshold) flagSuspicious(db, matchedOrder, `LARGE_AMOUNT>=${bigThreshold}`);
    if (settings.dailyLimit && matchedOrder.amount >= settings.dailyLimit * 0.9) flagSuspicious(db, matchedOrder, 'NEAR_DAILY_LIMIT');
    if (parsed.sender) {
      const since10 = Date.now() - 10 * 60 * 1000;
      const recent = db.transactions.filter((t) => t.sender && t.sender.toLowerCase() === String(parsed.sender).toLowerCase() && t.matchedOrderId && new Date(t.receivedAt).getTime() > since10).length;
      if (recent >= 5) flagSuspicious(db, matchedOrder, `VELOCITY_SAME_SENDER_${recent}_10min`);
    }
  } else if (parsed.amount >= (Number(process.env.SUSPICIOUS_AMOUNT) || 50000)) {
    addAlert(db, { type: 'UNMATCHED_LARGE_CREDIT', ref: parsed.utr, detail: `Bina order ke Rs${parsed.amount} credit evidence mila` });
  }
  addEvidence(db, {
    partnerId: matchedOrder?.partnerId || null, orderId: matchedOrder?.orderId || null, source,
    amount: parsed.amount, utr: parsed.utr, sender: parsed.sender,
    status: matchedOrder ? 'MATCHED' : 'UNMATCHED', raw: parsed.raw,
  });
  writeDb(db);

  if (matchedOrder) {
    { const _partner = (db.partners || []).find((x) => x.id === matchedOrder.partnerId);
    const _prefs = accountSettings({ role: matchedOrder.partnerId === 'master' ? 'master' : 'partner', id: matchedOrder.partnerId }, db).notifyPrefs;
    notifyPaymentPaid(matchedOrder, transaction, { prefs: _prefs, email: _partner?.email || ADMIN_EMAIL, phone: _partner?.phone || db.masterSettings?.phone || '', telegramChatId: _partner?.telegramChatId || db.masterSettings?.telegramChatId || '' });
    // Low balance alert (roz ek baar, threshold set ho to)
    const _threshold = Number(_partner?.lowBalanceThreshold) || 0;
    if (_threshold > 0) {
      const _bal = merchantBalance(db, matchedOrder.partnerId || 'master');
      const _today = new Date().toDateString();
      if (_bal < _threshold && _partner && _partner._lowAlertDate !== _today) {
        _partner._lowAlertDate = _today;
        writeDb(db);
        notifySimple('⚠️ <b>XPAY Low Balance Alert</b>', [`Merchant: ${matchedOrder.partnerId}`, `Balance: ₹${_bal} (threshold ₹${_threshold})`]).catch(() => {});
      }
    } }
  broadcastEvent({ type: 'payment.paid', orderId: matchedOrder.orderId, partnerId: matchedOrder.partnerId || 'master', amount: matchedOrder.amount, at: new Date().toISOString() });
    // Fire merchant callback in background (retries inside); never blocks the phone webhook.
    const secret = callbackSecretFor(matchedOrder, db);
    firePaymentCallback(matchedOrder, transaction, secret).then((res) => {
      const db2 = readDb();
      db2.webhookLogs ||= [];
      db2.webhookLogs.unshift({ id: `WHK_${crypto.randomBytes(4).toString('hex').toUpperCase()}`, orderId: matchedOrder.orderId, partnerId: matchedOrder.partnerId || 'master', url: matchedOrder.callbackUrl, delivered: res.delivered, attempts: res.attempts, at: new Date().toISOString() });
      if (db2.webhookLogs.length > 500) db2.webhookLogs = db2.webhookLogs.slice(0, 500);
      writeDb(db2);
    }).catch(() => {});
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
  return res.json({ ok: true, ...(await processCredit(parsed, { packageName, source: 'notification', timestamp: Number(req.body?.timestamp) || null })) });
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
  return res.json({ ok: true, ...(await processCredit(parsed, { source: 'sms', timestamp: Number(req.body?.timestamp) || null })) });
});

// 5. List recent received transactions (partner-wise filter)
app.get('/api/transactions', requireAuth, (req, res) => {
  const db = readDb();
  const pid = scopedPartnerId(req);
  let txs = pid ? db.transactions.filter((t) => t.partnerId === pid) : db.transactions;
  txs = applyTxFilters(txs, req);
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  res.json({ ok: true, transactions: txs.slice(0, limit) });
});

// ---------- 2FA (TOTP) ----------
function accountTotpFields(account, db) {
  if (account.role === 'partner') {
    const p = (db.partners || []).find((x) => x.id === account.id) || {};
    return { get: () => p, save: () => {} };
  }
  db.masterSettings ||= {};
  return { get: () => db.masterSettings, save: () => {} };
}

app.post('/api/auth/2fa/setup', requireAuth, requirePermission('twoFactor'), (req, res) => {
  const db = readDb();
  const fields = accountTotpFields(req.account, db);
  const secret = totpSecret();
  const acc = fields.get();
  if (req.account.role === 'partner') acc.totpPendingSecret = secret;
  else db.masterSettings.totpPendingSecret = secret;
  writeDb(db);
  res.json({ ok: true, secret, otpauthUrl: otpauthUrl(secret, req.account.email) });
});

app.post('/api/auth/2fa/enable', requireAuth, requirePermission('twoFactor'), (req, res) => {
  const db = readDb();
  const acc = accountTotpFields(req.account, db).get();
  const pending = acc.totpPendingSecret;
  if (!pending) return res.status(400).json({ ok: false, error: 'Pehle /api/auth/2fa/setup karo' });
  if (!verifyTotp(pending, req.body?.code)) return res.status(400).json({ ok: false, error: 'Galat code hai' });
  if (req.account.role === 'partner') { acc.totpSecret = pending; acc.totpEnabled = true; }
  else { db.masterSettings.totpSecret = pending; db.masterSettings.totpEnabled = true; }
  delete acc.totpPendingSecret;
  if (req.account.role === 'master') delete db.masterSettings.totpPendingSecret;
  logAudit(db, req.account, '2FA_ENABLED', req.account.email);
  writeDb(db);
  res.json({ ok: true, enabled: true });
});

app.post('/api/auth/2fa/verify', (req, res) => {
  const data = verifyToken(req.body?.tempToken || '');
  if (!data || !String(data.role).endsWith('-totp')) return res.status(401).json({ ok: false, error: 'Session expire, dobara login karo' });
  const db = readDb();
  if (data.role === 'master-totp') {
    if (!verifyTotp(db.masterSettings?.totpSecret, req.body?.code)) return res.status(401).json({ ok: false, error: 'Galat code' });
    const token = makeToken({ sub: 'master', role: 'master', email: data.email });
    return res.json({ ok: true, token, account: { id: 'master', role: 'master', email: data.email } });
  }
  const p = (db.partners || []).find((x) => x.id === data.sub);
  if (!p || !verifyTotp(p.totpSecret, req.body?.code)) return res.status(401).json({ ok: false, error: 'Galat code' });
  const token = makeToken({ sub: p.id, role: 'partner', email: p.email });
  return res.json({ ok: true, token, account: { id: p.id, role: 'partner', email: p.email } });
});

// ---------- Merchant registration (pending, master approve karega) ----------
app.post('/api/merchants/register', (req, res) => {
  const { name, businessName = '', email, password, upiId = '', phone = '' } = req.body || {};
  if (!name || !email || !password) return res.status(400).json({ ok: false, error: 'name, email, password chahiye' });
  const db = readDb();
  if ((db.partners || []).some((p) => p.email?.toLowerCase() === String(email).toLowerCase())) {
    return res.status(400).json({ ok: false, error: 'Ye email pehle se registered hai' });
  }
  const partner = {
    id: `PAR_${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    name: String(name), businessName: String(businessName || name), email: String(email).toLowerCase(),
    passwordHash: hashPassword(password), apiKey: crypto.randomBytes(24).toString('hex'),
    apiSecret: crypto.randomBytes(32).toString('hex'), upiId: String(upiId || ''), phone: String(phone || ''),
    merchantName: String(name), callbackUrl: null, commissionPercent: 0, fixedFee: 0,
    dailyLimit: null, monthlyLimit: null, brandName: String(businessName || name),
    primaryColor: '#4f46e5', secondaryColor: '#9333ea', allowedIps: '',
    consent: { termsVersion: '1.0', termsAcceptedAt: new Date().toISOString(), smsEvidence: true, notificationEvidence: true, emailSync: true },
    status: 'pending', active: false, createdAt: new Date().toISOString(),
  };
  db.partners.push(partner);
  logAudit(db, { email: partner.email, role: 'public' }, 'MERCHANT_REGISTERED', partner.id);
  writeDb(db);
  res.status(201).json({ ok: true, merchantId: partner.id, status: 'pending', note: 'Admin approve karega, phir API key se login hoga.' });
});

// ---------- Super admin platform stats ----------
app.get('/api/platform/stats', requireAuth, requireAdminPerm('finance'), (_req, res) => {
  const db = readDb();
  const partners = db.partners || [];
  const paid = db.orders.filter((o) => o.status === 'PAID');
  const sum = (list, f = (o) => o.amount) => Math.round(list.reduce((a, o) => a + f(o), 0) * 100) / 100;
  const now = new Date();
  const startDay = new Date(now); startDay.setHours(0, 0, 0, 0);
  const startMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const fees = (db.ledger || []).filter((e) => e.type === 'FEE').reduce((a, e) => a + Math.abs(e.amount), 0);
  res.json({
    ok: true,
    merchantsTotal: partners.length + 1,
    merchantsActive: partners.filter((p) => partnerIsActive(p)).length + 1,
    merchantsSuspended: partners.filter((p) => p.status === 'suspended').length,
    merchantsPending: partners.filter((p) => p.status === 'pending').length,
    transactionsTotal: db.orders.length,
    successful: paid.length,
    pending: db.orders.filter((o) => o.status === 'PENDING').length,
    failed: db.orders.filter((o) => o.status === 'EXPIRED' || o.status === 'CANCELLED').length,
    volume: sum(paid),
    collectedToday: sum(paid.filter((o) => new Date(o.paidAt || o.createdAt) >= startDay)),
    collectedMonth: sum(paid.filter((o) => new Date(o.paidAt || o.createdAt) >= startMonth)),
    gatewayRevenue: Math.round(fees * 100) / 100,
    commission: Math.round(fees * 100) / 100,
    unsettled: Math.round(((db.ledger || []).reduce((a, e) => a + e.amount, 0)) * 100) / 100,
    evidenceTotal: (db.evidence || []).length,
    devicesActive: (db.devices || []).filter((d) => !d.revoked).length,
  });
});

// ---------- Ledger / balance ----------
app.get('/api/ledger', requireAuth, (req, res) => {
  const db = readDb();
  res.json({ ok: true, entries: scopedList(req, db.ledger || []).slice(0, 100) });
});

app.get('/api/balance', requireAuth, (req, res) => {
  const db = readDb();
  const pid = scopedPartnerId(req) || req.account.id;
  const settledTotal = (db.settlements || []).filter((x) => x.partnerId === pid && x.status === 'SETTLED').reduce((a, x) => a + x.amount, 0);
  const pendingTotal = (db.settlements || []).filter((x) => x.partnerId === pid && x.status === 'PENDING').reduce((a, x) => a + x.amount, 0);
  const balance = merchantBalance(db, pid);
  res.json({
    ok: true, partnerId: pid,
    balance, totalBalance: balance,
    availableBalance: Math.round((balance - settledTotal - pendingTotal) * 100) / 100,
    settledTotal: Math.round(settledTotal * 100) / 100,
    pendingSettlements: Math.round(pendingTotal * 100) / 100,
  });
});

// ---------- Settlements ----------
app.get('/api/settlements', requireAuth, requirePermission('settlementsView'), (req, res) => {
  res.json({ ok: true, settlements: scopedList(req, readDb().settlements || []).slice(0, 50) });
});

app.post('/api/settlements', requireAuth, requireAdminPerm('finance'), (req, res) => {
  const { partnerId, amount, note = '' } = req.body || {};
  if (!partnerId) return res.status(400).json({ ok: false, error: 'partnerId chahiye' });
  const db = readDb();
  const settled = (db.settlements || []).filter((x) => x.partnerId === partnerId && (x.status === 'SETTLED' || x.status === 'PENDING')).reduce((a, x) => a + x.amount, 0);
  const available = Math.round((merchantBalance(db, partnerId) - settled) * 100) / 100;
  const amt = amount !== undefined ? Number(amount) : available;
  if (!(amt > 0) || amt > available) return res.status(400).json({ ok: false, error: `Amount galat hai. Available settlement: ${available}` });
  const settlement = {
    id: `SET_${crypto.randomBytes(4).toString('hex').toUpperCase()}`, partnerId, amount: amt,
    status: 'PENDING', note: String(note), createdAt: new Date().toISOString(), settledAt: null,
  };
  db.settlements.unshift(settlement);
  logAudit(db, req.account, 'SETTLEMENT_CREATED', `${settlement.id} ${partnerId} Rs${amt}`);
  writeDb(db);
  res.status(201).json({ ok: true, settlement });
});

app.put('/api/settlements/:id', requireAuth, requireAdminPerm('finance'), (req, res) => {
  const db = readDb();
  const st = (db.settlements || []).find((x) => x.id === req.params.id);
  if (!st) return res.status(404).json({ ok: false, error: 'Settlement nahi mila' });
  const status = String(req.body?.status || '').toUpperCase();
  if (!['SETTLED', 'FAILED', 'PENDING'].includes(status)) return res.status(400).json({ ok: false, error: 'status SETTLED/FAILED/PENDING rakho' });
  st.status = status;
  if (status === 'SETTLED') st.settledAt = new Date().toISOString();
  if (status === 'FAILED') {
    alertBoth('⚠️ XPAY Settlement FAILED', [`Settlement: ${st.id}`, `Merchant: ${st.partnerId}`, `Amount: ₹${st.amount}`], partnerEmail(db, st.partnerId));
  }
  if (status === 'SETTLED') {
    alertBoth('🏦 XPAY Settlement Done', [`Settlement: ${st.id}`, `Merchant: ${st.partnerId}`, `Amount: ₹${st.amount}`], partnerEmail(db, st.partnerId));
    const _p = (db.partners || []).find((x) => x.id === st.partnerId);
    const _url = _p?.callbackUrl || db.masterSettings?.callbackUrl;
    if (_url) fireEventCallback({ url: _url, secret: _p?.apiSecret || _p?.apiKey || API_KEY, payload: { event: 'settlement.settled', settlementId: st.id, partnerId: st.partnerId, amount: st.amount, status: 'SETTLED' } }).catch(() => {});
  }
  logAudit(db, req.account, 'SETTLEMENT_' + status, st.id);
  writeDb(db);
  res.json({ ok: true, settlement: st });
});

// ---------- Refunds (manual approval; asli paisa wapas PSP/bank karega) ----------
app.get('/api/refunds', requireAuth, (req, res) => {
  res.json({ ok: true, refunds: scopedList(req, readDb().refunds || []).slice(0, 50) });
});

app.post('/api/refunds', requireAuth, requirePermission('refunds'), (req, res) => {
  const { orderId, amount, reason = '' } = req.body || {};
  const db = readDb();
  const order = db.orders.find((o) => o.orderId === orderId);
  if (!order) return res.status(404).json({ ok: false, error: 'Order nahi mila' });
  if (req.account.role === 'partner' && (order.partnerId || 'master') !== req.account.id) {
    return res.status(403).json({ ok: false, error: 'Ye order tumhara nahi hai' });
  }
  if (order.status !== 'PAID') return res.status(400).json({ ok: false, error: 'Sirf PAID order refund ho sakta hai' });
  const amt = amount !== undefined ? Number(amount) : order.amount;
  if (!(amt > 0) || amt > order.amount) return res.status(400).json({ ok: false, error: 'Amount galat hai' });
  const refund = {
    id: `REF_${crypto.randomBytes(4).toString('hex').toUpperCase()}`, orderId: order.orderId,
    partnerId: order.partnerId || 'master', amount: amt, reason: String(reason),
    status: 'REQUESTED', createdAt: new Date().toISOString(),
  };
  db.refunds.unshift(refund);
  order.txStatus = 'REFUND_PENDING';
  logAudit(db, req.account, 'REFUND_REQUESTED', `${refund.id} ${orderId} Rs${amt}`);
  writeDb(db);
  res.status(201).json({ ok: true, refund, note: 'Master approve karega; asli refund bank/PSP se hoga, yahan sirf record + ledger entry banege.' });
});

app.put('/api/refunds/:id', requireAuth, requireAdminPerm('finance'), (req, res) => {
  const db = readDb();
  const refund = (db.refunds || []).find((x) => x.id === req.params.id);
  if (!refund) return res.status(404).json({ ok: false, error: 'Refund nahi mila' });
  const status = String(req.body?.status || '').toUpperCase();
  if (!['APPROVED', 'REJECTED'].includes(status)) return res.status(400).json({ ok: false, error: 'status APPROVED/REJECTED rakho' });
  refund.status = status;
  if (status === 'APPROVED' && !refund.ledgerDone) {
    refund.ledgerDone = true;
    db.ledger.unshift({
      id: `LED_${crypto.randomBytes(4).toString('hex').toUpperCase()}`, partnerId: refund.partnerId,
      orderId: refund.orderId, type: 'REFUND', amount: -refund.amount, fee: 0, utr: null, createdAt: new Date().toISOString(),
    });
    const order = db.orders.find((o) => o.orderId === refund.orderId);
    if (order) {
      order.refundedAmount = Math.round(((order.refundedAmount || 0) + refund.amount) * 100) / 100;
      order.txStatus = order.refundedAmount >= order.amount ? 'REFUNDED' : (order.bankConfirmed ? 'SUCCESS' : 'EVIDENCE_RECEIVED');
    }
  }
  logAudit(db, req.account, 'REFUND_' + status, refund.id);
  writeDb(db);
  if (status === 'APPROVED') {
    alertBoth('↩️ XPAY Refund Approved', [`Refund: ${refund.id}`, `Order: ${refund.orderId}`, `Amount: ₹${refund.amount}`], partnerEmail(db, refund.partnerId));
    const _partner = (db.partners || []).find((x) => x.id === refund.partnerId);
    const _order = db.orders.find((o) => o.orderId === refund.orderId);
    if (_order?.callbackUrl) fireEventCallback({ url: _order.callbackUrl, secret: callbackSecretFor(_order, db), payload: { event: 'refund.approved', refundId: refund.id, orderId: refund.orderId, merchantOrderId: _order.merchantOrderId || null, amount: refund.amount, status: 'APPROVED' } }).catch(() => {});
    void _partner;
  }
  res.json({ ok: true, refund });
});

// ---------- Evidence + bank confirmation ----------
app.get('/api/evidence', requireAuth, (req, res) => {
  res.json({ ok: true, evidence: scopedList(req, readDb().evidence || []).slice(0, 100) });
});

app.post('/api/orders/:orderId/confirm-bank', requireAuth, requireAdminPerm('finance'), (req, res) => {
  const db = readDb();
  const order = db.orders.find((o) => o.orderId === req.params.orderId);
  if (!order) return res.status(404).json({ ok: false, error: 'Order nahi mila' });
  order.bankConfirmed = true;
  order.verificationStatus = 'BANK_CONFIRMED';
  order.txStatus = 'SUCCESS';
  order.bankConfirmedAt = new Date().toISOString();
  if (req.body?.utr) order.bankUtr = String(req.body.utr);
  logAudit(db, req.account, 'BANK_CONFIRMED', order.orderId);
  writeDb(db);
  if (order.callbackUrl) {
    fireEventCallback({ url: order.callbackUrl, secret: callbackSecretFor(order, db), payload: { event: 'payment.confirmed', eventId: `evt_conf_${order.orderId}`, orderId: order.orderId, merchantOrderId: order.merchantOrderId || null, amount: order.amount, utr: order.bankUtr || order.utr || null, txStatus: 'SUCCESS', bankConfirmed: true } }).catch(() => {});
  }
  res.json({ ok: true, orderId: order.orderId, bankConfirmed: true, verificationStatus: order.verificationStatus });
});

// ---------- Apni API credentials ----------
app.post('/api/api-keys/regenerate-credentials', requireAuth, requirePermission('apiKeys'), (req, res) => {
  if (req.account.role !== 'partner') {
    return res.json({ ok: true, note: 'Master credentials Render Environment (.env) se manage hote hain — yahan regenerate nahi hote.' });
  }
  const db = readDb();
  const p = db.partners.find((x) => x.id === req.account.id);
  if (!p) return res.status(404).json({ ok: false, error: 'Merchant nahi mila' });
  p.apiKey = crypto.randomBytes(24).toString('hex');
  p.apiSecret = crypto.randomBytes(32).toString('hex');
  logAudit(db, req.account, 'CREDENTIALS_REGENERATED', p.id);
  writeDb(db);
  res.json({ ok: true, apiKey: p.apiKey, apiSecret: p.apiSecret, note: 'Nayi keys copy karlo — purani keys turant band. Website/app me nayi lagana hoga. Capture APK me bhi nayi API key/device dobara register karna.' });
});
app.get('/api/api-keys', requireAuth, (req, res) => {
  const db = readDb();
  if (req.account.role === 'partner') {
    const p = db.partners.find((x) => x.id === req.account.id);
    if (!hasPermission(req.account, 'apiKeys')) {
      return res.json({ ok: true, apiKey: '••••••••', apiSecret: '••••••••', webhookSecretHint: 'API keys dekhne ki permission band hai (super admin se khulwao).' });
    }
    return res.json({ ok: true, apiKey: p?.apiKey || null, apiSecret: p?.apiSecret || null, webhookSecretHint: 'Callback HMAC = apiSecret (ya server WEBHOOK_SECRET)' });
  }
  res.json({ ok: true, apiKey: API_KEY || null, apiSecret: process.env.WEBHOOK_SECRET ? '(server WEBHOOK_SECRET set hai)' : null, note: 'Master credentials .env / Render Environment me hain.' });
});

// ---------- Devices (Capture APK) ----------
app.post('/api/devices/register', requireAuth, requirePermission('devices'), (req, res) => {
  const db = readDb();
  const token = crypto.randomBytes(32).toString('hex');
  const device = {
    id: `DEV_${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    partnerId: req.account.id, name: String(req.body?.deviceName || 'Android Device'),
    tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
    revoked: false, smsProcessed: 0, notificationsProcessed: 0, emailsProcessed: 0,
    matched: 0, duplicates: 0, errors: 0, lastSyncAt: null, createdAt: new Date().toISOString(),
  };
  db.devices ||= [];
  db.devices.unshift(device);
  logAudit(db, req.account, 'DEVICE_REGISTERED', device.id);
  writeDb(db);
  res.status(201).json({ ok: true, deviceId: device.id, deviceToken: token, note: 'Ye token Capture APK me save hoga — API key APK me nahi rakho to isse chalega.' });
});

app.get('/api/devices', requireAuth, (req, res) => {
  const list = scopedList(req, readDb().devices || []).map(({ tokenHash, ...d }) => d);
  res.json({ ok: true, devices: list });
});

app.post('/api/devices/:id/sync', requireAuth, (req, res) => {
  const db = readDb();
  const dev = (db.devices || []).find((d) => d.id === req.params.id);
  if (!dev) return res.status(404).json({ ok: false, error: 'Device nahi mila' });
  if (req.account.role === 'partner' && dev.partnerId !== req.account.id && !req.account.device) {
    return res.status(403).json({ ok: false, error: 'Ye device tumhara nahi hai' });
  }
  for (const k of ['smsProcessed', 'notificationsProcessed', 'emailsProcessed', 'matched', 'duplicates', 'errors']) {
    if (req.body?.[k] !== undefined) dev[k] = Number(req.body[k]) || 0;
  }
  dev.lastSyncAt = new Date().toISOString();
  dev.lastSeenIp = clientIp(req);
  writeDb(db);
  res.json({ ok: true, device: { ...dev, tokenHash: undefined } });
});

app.post('/api/devices/:id/revoke', requireAuth, (req, res) => {
  const db = readDb();
  const dev = (db.devices || []).find((d) => d.id === req.params.id);
  if (!dev) return res.status(404).json({ ok: false, error: 'Device nahi mila' });
  if (req.account.role !== 'master' && dev.partnerId !== req.account.id) return res.status(403).json({ ok: false, error: 'Haq nahi hai' });
  dev.revoked = true;
  alertBoth('📱 XPAY Device Disconnected', [`Device: ${dev.id}`, `Merchant: ${dev.partnerId}`, 'Device revoke ho gaya hai — phone ab evidence nahi bhejega.'], partnerEmail(db, dev.partnerId));
  logAudit(db, req.account, 'DEVICE_REVOKED', dev.id);
  writeDb(db);
  res.json({ ok: true, deviceId: dev.id, revoked: true });
});

// ---------- Logs ----------
app.get('/api/audit-logs', requireAuth, requireAdminPerm('logs'), (_req, res) => {
  res.json({ ok: true, logs: (readDb().auditLogs || []).slice(0, 100) });
});
app.get('/api/api-logs', requireAuth, (req, res) => {
  res.json({ ok: true, logs: scopedList(req, readDb().apiLogs || []).slice(0, 100) });
});
app.get('/api/webhook-logs', requireAuth, (req, res) => {
  res.json({ ok: true, logs: scopedList(req, readDb().webhookLogs || []).slice(0, 100) });
});

// ---------- Support tickets ----------
app.get('/api/tickets', requireAuth, (req, res) => {
  res.json({ ok: true, tickets: scopedList(req, readDb().tickets || []).slice(0, 50) });
});
app.post('/api/tickets', requireAuth, requirePermission('tickets'), (req, res) => {
  const { subject = '', message = '' } = req.body || {};
  if (!subject || !message) return res.status(400).json({ ok: false, error: 'subject aur message chahiye' });
  const db = readDb();
  const ticket = {
    id: `TKT_${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    partnerId: req.account.id, subject: String(subject), message: String(message),
    status: 'OPEN', reply: '', createdAt: new Date().toISOString(),
  };
  db.tickets.unshift(ticket);
  writeDb(db);
  res.status(201).json({ ok: true, ticket });
});
app.put('/api/tickets/:id', requireMaster, (req, res) => {
  const db = readDb();
  const t = (db.tickets || []).find((x) => x.id === req.params.id);
  if (!t) return res.status(404).json({ ok: false, error: 'Ticket nahi mila' });
  if (req.body?.reply !== undefined) t.reply = String(req.body.reply);
  if (req.body?.status) t.status = String(req.body.status).toUpperCase();
  writeDb(db);
  res.json({ ok: true, ticket: t });
});

// ---------- CSV exports ----------
app.get('/api/transactions.csv', requireAuth, (req, res) => {
  const db = readDb();
  const rows = applyTxFilters(scopedList(req, db.transactions || []), req).map((t) => ({
    txId: t.txId, amount: t.amount, sender: t.sender || '', utr: t.utr || '',
    source: t.source || t.sourceApp || '', matchedOrderId: t.matchedOrderId || '', receivedAt: t.receivedAt,
  }));
  res.type('text/csv').set('Content-Disposition', 'attachment; filename="transactions.csv"')
    .send(toCsv(rows, ['txId', 'amount', 'sender', 'utr', 'source', 'matchedOrderId', 'receivedAt']));
});
app.get('/api/orders.csv', requireAuth, (req, res) => {
  const db = readDb();
  const rows = applyTxFilters(scopedList(req, db.orders || []), req).map((o) => ({
    orderId: o.orderId, merchantOrderId: o.merchantOrderId || '', amount: o.amount, baseAmount: o.baseAmount,
    status: o.status, utr: o.transactionId || '', createdAt: o.createdAt, paidAt: o.paidAt || '',
  }));
  res.type('text/csv').set('Content-Disposition', 'attachment; filename="orders.csv"')
    .send(toCsv(rows, ['orderId', 'merchantOrderId', 'amount', 'baseAmount', 'status', 'utr', 'createdAt', 'paidAt']));
});

// ---------- Invoice page ----------
app.get('/invoice/:orderId', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'invoice.html')));

// ---------- Live events (SSE) ----------
app.get('/api/events/stream', (req, res) => {
  const account = authAccount(req);
  if (!account) return res.status(401).json({ ok: false, error: 'login chahiye' });
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.write(`data: ${JSON.stringify({ type: 'connected', at: new Date().toISOString() })}\n\n`);
  sseClients.add(res);
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
  req.on('close', () => { clearInterval(ping); sseClients.delete(res); });
});

// ---------- Analytics (last N days collection) ----------
app.get('/api/analytics/daily', requireAuth, (req, res) => {
  const db = readDb();
  const days = Math.min(30, Math.max(1, Number(req.query.days) || 7));
  const pid = scopedPartnerId(req);
  const scoped = pid ? db.orders.filter((o) => (o.partnerId || 'master') === pid) : db.orders;
  const paid = scoped.filter((o) => o.status === 'PAID');
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i);
    const next = new Date(d); next.setDate(next.getDate() + 1);
    const dayOrders = paid.filter((o) => { const t = new Date(o.paidAt || o.createdAt); return t >= d && t < next; });
    out.push({ date: d.toISOString().slice(0, 10), amount: Math.round(dayOrders.reduce((a, o) => a + o.amount, 0) * 100) / 100, count: dayOrders.length });
  }
  const total = scoped.length;
  res.json({ ok: true, days: out, successRate: total ? Math.round((paid.length / total) * 1000) / 10 : 0, totalOrders: total, paidOrders: paid.length });
});

// ---------- Password change ----------
app.post('/api/auth/change-password', requireAuth, (req, res) => {
  const current = String(req.body?.currentPassword || '');
  const next = String(req.body?.newPassword || '');
  if (next.length < 6) return res.status(400).json({ ok: false, error: 'Naya password kam se kam 6 character' });
  const db = readDb();
  if (req.account.role === 'partner') {
    const p = db.partners.find((x) => x.id === req.account.id);
    if (!p || !verifyPassword(current, p.passwordHash)) return res.status(401).json({ ok: false, error: 'Purana password galat hai' });
    p.passwordHash = hashPassword(next);
    logAudit(db, req.account, 'PASSWORD_CHANGED', p.email);
    writeDb(db);
    return res.json({ ok: true });
  }
  const currentOk = masterPasswordOk(db, current);
  if (!currentOk) return res.status(401).json({ ok: false, error: 'Purana password galat hai' });
  db.masterSettings ||= {};
  db.masterSettings.passwordHash = hashPassword(next);
  logAudit(db, req.account, 'PASSWORD_CHANGED', 'master');
  writeDb(db);
  res.json({ ok: true, note: 'Ab naye password se login karo (purana token chalta rahega, logout kar lena).' });
});

app.put('/api/auth/username', requireAuth, (req, res) => {
  if (req.account.role !== 'master') return res.status(403).json({ ok: false, error: 'Sirf master admin apna username badal sakta hai' });
  const current = String(req.body?.currentPassword || '');
  const newUsername = String(req.body?.newUsername || '').trim().toLowerCase();
  if (!/^[a-z0-9_.\-]{3,32}$/.test(newUsername)) return res.status(400).json({ ok: false, error: 'Username 3-32 character hona chahiye (letters, numbers, . _ -)' });
  const db = readDb();
  const currentOk = masterPasswordOk(db, current);
  if (!currentOk) return res.status(401).json({ ok: false, error: 'Current password galat hai' });
  db.masterSettings ||= {};
  db.masterSettings.username = newUsername;
  logAudit(db, req.account, 'USERNAME_CHANGED', newUsername);
  writeDb(db);
  res.json({ ok: true, username: newUsername, note: 'Ab isi username se login hoga (purana email bhi chalega). Permanent karne ke liye Render Environment me ADMIN_USERNAME bhi set kar dein.' });
});

app.get('/api/auth/login-history', requireAuth, (req, res) => {
  const db = readDb();
  const all = db.loginHistory || [];
  const rows = req.account.role === 'master' ? all : all.filter((l) => l.email === req.account.email);
  res.json({ ok: true, history: rows.slice(0, 50) });
});

// ---------- Single refund status ----------
// ---------- Refund status (public track) ----------
app.get('/api/refunds/track', (req, res) => {
  const orderId = String(req.query.orderId || '');
  const refunds = (readDb().refunds || []).filter((r) => r.orderId === orderId)
    .map((r) => ({ refundId: r.id, amount: r.amount, status: r.status, createdAt: r.createdAt }));
  res.json({ ok: true, orderId, refunds });
});

app.get('/api/refunds/:id', requireAuth, (req, res) => {
  const refund = (readDb().refunds || []).find((x) => x.id === req.params.id);
  if (!refund) return res.status(404).json({ ok: false, error: 'Refund nahi mila' });
  if (req.account.role === 'partner' && refund.partnerId !== req.account.id) return res.status(403).json({ ok: false, error: 'Haq nahi hai' });
  res.json({ ok: true, refund });
});

// ---------- Email accounts (per merchant, IMAP app password) ----------
app.get('/api/email-accounts', requireAuth, (req, res) => {
  const list = scopedList(req, readDb().emailAccounts || []).map(({ appPassword, ...a }) => ({ ...a, hasPassword: Boolean(appPassword) }));
  res.json({ ok: true, accounts: list });
});

app.post('/api/email-accounts', requireAuth, (req, res) => {
  const { user, appPassword, syncSpam = true } = req.body || {};
  if (!user || !appPassword) return res.status(400).json({ ok: false, error: 'user (gmail) aur appPassword chahiye' });
  const db = readDb();
  db.emailAccounts ||= [];
  if (db.emailAccounts.some((a) => a.user === String(user).trim())) return res.status(400).json({ ok: false, error: 'Ye email pehle se juda hai' });
  const acc = {
    id: `EML_${crypto.randomBytes(4).toString('hex').toUpperCase()}`, partnerId: req.account.id,
    user: String(user).trim(), appPassword: String(appPassword), syncSpam: Boolean(syncSpam),
    status: 'connected', lastSyncAt: null, scanned: 0, matched: 0, createdAt: new Date().toISOString(),
  };
  db.emailAccounts.unshift(acc);
  logAudit(db, req.account, 'EMAIL_CONNECTED', acc.user);
  writeDb(db);
  const { appPassword: _pw, ...pub } = acc;
  res.status(201).json({ ok: true, account: pub, note: 'Server har EMAIL_POLL_SECONDS me INBOX + Spam (on ho to) check karega. Password sirf server DB me rehta hai; OAuth production roadmap me hai.' });
});

app.put('/api/email-accounts/:id', requireAuth, (req, res) => {
  const db = readDb();
  const acc = (db.emailAccounts || []).find((a) => a.id === req.params.id);
  if (!acc) return res.status(404).json({ ok: false, error: 'Account nahi mila' });
  if (req.account.role === 'partner' && acc.partnerId !== req.account.id) return res.status(403).json({ ok: false, error: 'Haq nahi hai' });
  if (req.body?.syncSpam !== undefined) acc.syncSpam = Boolean(req.body.syncSpam);
  if (req.body?.status) acc.status = String(req.body.status);
  writeDb(db);
  const { appPassword: _pw, ...pub } = acc;
  res.json({ ok: true, account: pub });
});

app.delete('/api/email-accounts/:id', requireAuth, (req, res) => {
  const db = readDb();
  const idx = (db.emailAccounts || []).findIndex((a) => a.id === req.params.id);
  if (idx < 0) return res.status(404).json({ ok: false, error: 'Account nahi mila' });
  const acc = db.emailAccounts[idx];
  if (req.account.role === 'partner' && acc.partnerId !== req.account.id) return res.status(403).json({ ok: false, error: 'Haq nahi hai' });
  db.emailAccounts.splice(idx, 1);
  logAudit(db, req.account, 'EMAIL_DISCONNECTED', acc.user);
  writeDb(db);
  res.json({ ok: true, disconnected: acc.id });
});

// ---------- Auto settlement (T+0 / T+1 config; sirf PENDING record banata hai, paisa bank se jayega) ----------
function runAutoSettlements() {
  try {
    const db = readDb();
    let changed = false;
    const accounts = [{ id: 'master', settings: accountSettings({ role: 'master' }, db) },
      ...(db.partners || []).filter((p) => partnerIsActive(p)).map((p) => ({ id: p.id, settings: accountSettings({ role: 'partner', id: p.id }, db) }))];
    for (const acc of accounts) {
      const cycle = acc.settings.settlementCycle;
      if (!acc.settings.autoSettle || cycle === 'manual') continue;
      if ((db.settlements || []).some((x) => x.partnerId === acc.id && x.status === 'PENDING')) continue;
      const settledSum = (db.settlements || []).filter((x) => x.partnerId === acc.id && x.status === 'SETTLED').reduce((a, x) => a + x.amount, 0);
      const available = Math.round((merchantBalance(db, acc.id) - settledSum) * 100) / 100;
      if (!(available > 0)) continue;
      // T+1: kal se purane PAID hi eligible; T+0: sab paid eligible (record hi banta hai)
      let eligible = available;
      if (cycle === 'T+1') {
        const cutoff = new Date(); cutoff.setHours(0, 0, 0, 0);
        const oldPaid = db.orders.filter((o) => (o.partnerId || 'master') === acc.id && o.status === 'PAID' && new Date(o.paidAt || o.createdAt) < cutoff);
        const feeOld = (db.ledger || []).filter((e) => e.partnerId === acc.id && new Date(e.createdAt) < cutoff).reduce((a, e) => a + e.amount, 0);
        eligible = Math.round((feeOld - settledSum) * 100) / 100;
        if (!(eligible > 0)) continue;
      }
      const st = {
        id: `SET_${crypto.randomBytes(4).toString('hex').toUpperCase()}`, partnerId: acc.id, amount: eligible,
        status: 'PENDING', note: `Auto settlement (${cycle})`, createdAt: new Date().toISOString(), settledAt: null,
      };
      db.settlements.unshift(st);
      changed = true;
      notifyTelegram(`🏦 <b>XPAY Auto Settlement ban gaya</b>\n${st.id} · ${acc.id} · ₹${eligible} (${cycle})`).catch(() => {});
    }
    if (changed) writeDb(db);
  } catch (e) { console.error('auto settlement error:', e.message); }
}

app.post('/api/settlements/auto-run', requireAuth, requireAdminPerm('finance'), (_req, res) => {
  runAutoSettlements();
  res.json({ ok: true, settlements: (readDb().settlements || []).slice(0, 10) });
});

// ---------- Admin users (sub-admins with roles) ----------
const ADMIN_PRESETS = {
  viewer: ['logs'],
  support: ['logs', 'support'],
  finance: ['logs', 'finance'],
};
app.get('/api/admin-users', requireMaster, (_req, res) => {
  const list = (readDb().adminUsers || []).map(({ passwordHash, ...a }) => a);
  res.json({ ok: true, users: list });
});
app.post('/api/admin-users', requireMaster, (req, res) => {
  const { name = '', email, password, role = 'viewer' } = req.body || {};
  if (!email || !password) return res.status(400).json({ ok: false, error: 'email aur password chahiye' });
  const db = readDb();
  db.adminUsers ||= [];
  if (db.adminUsers.some((u) => u.email.toLowerCase() === String(email).toLowerCase())) return res.status(400).json({ ok: false, error: 'Ye email pehle se hai' });
  const user = {
    id: `ADM_${crypto.randomBytes(4).toString('hex').toUpperCase()}`, name: String(name), email: String(email).toLowerCase(),
    passwordHash: hashPassword(password), role: String(role), permissions: [...(ADMIN_PRESETS[role] || [])],
    active: true, createdAt: new Date().toISOString(),
  };
  db.adminUsers.unshift(user);
  logAudit(db, req.account, 'ADMIN_USER_CREATED', `${user.id} ${user.email} (${user.role})`);
  writeDb(db);
  const { passwordHash, ...pub } = user;
  res.status(201).json({ ok: true, user: pub });
});
app.put('/api/admin-users/:id', requireMaster, (req, res) => {
  const db = readDb();
  const u = (db.adminUsers || []).find((x) => x.id === req.params.id);
  if (!u) return res.status(404).json({ ok: false, error: 'User nahi mila' });
  if (req.body?.active !== undefined) u.active = Boolean(req.body.active);
  if (req.body?.role && ADMIN_PRESETS[req.body.role]) { u.role = req.body.role; u.permissions = [...ADMIN_PRESETS[req.body.role]]; }
  if (req.body?.password) u.passwordHash = hashPassword(req.body.password);
  logAudit(db, req.account, 'ADMIN_USER_UPDATED', u.id);
  writeDb(db);
  const { passwordHash, ...pub } = u;
  res.json({ ok: true, user: pub });
});

// ---------- Disputes ----------
app.get('/api/disputes', requireAuth, (req, res) => {
  res.json({ ok: true, disputes: scopedList(req, readDb().disputes || []).slice(0, 50) });
});
app.post('/api/disputes', requireAuth, requirePermission('disputes'), (req, res) => {
  const { orderId, reason = '', amount } = req.body || {};
  const db = readDb();
  const order = db.orders.find((o) => o.orderId === orderId);
  if (!order) return res.status(404).json({ ok: false, error: 'Order nahi mila' });
  if (req.account.role === 'partner' && (order.partnerId || 'master') !== req.account.id) return res.status(403).json({ ok: false, error: 'Ye order tumhara nahi hai' });
  db.disputes ||= [];
  const dispute = {
    id: `DSP_${crypto.randomBytes(4).toString('hex').toUpperCase()}`, orderId: order.orderId,
    partnerId: order.partnerId || 'master', amount: amount !== undefined ? Number(amount) : order.amount,
    reason: String(reason), status: 'OPEN', createdAt: new Date().toISOString(),
  };
  db.disputes.unshift(dispute);
  logAudit(db, req.account, 'DISPUTE_CREATED', `${dispute.id} ${orderId}`);
  writeDb(db);
  res.status(201).json({ ok: true, dispute });
});
app.put('/api/disputes/:id', requireAuth, requireAdminPerm(['support', 'finance']), (req, res) => {
  const db = readDb();
  const d = (db.disputes || []).find((x) => x.id === req.params.id);
  if (!d) return res.status(404).json({ ok: false, error: 'Dispute nahi mila' });
  const status = String(req.body?.status || '').toUpperCase();
  if (!['OPEN', 'INVESTIGATING', 'RESOLVED', 'REJECTED'].includes(status)) return res.status(400).json({ ok: false, error: 'status OPEN/INVESTIGATING/RESOLVED/REJECTED' });
  d.status = status;
  if (req.body?.resolution !== undefined) d.resolution = String(req.body.resolution);
  logAudit(db, req.account, 'DISPUTE_' + status, d.id);
  writeDb(db);
  res.json({ ok: true, dispute: d });
});

// ---------- Bank reconciliation ----------
app.get('/api/reconciliation', requireAuth, requireAdminPerm('finance'), (req, res) => {
  const db = readDb();
  const paid = db.orders.filter((o) => o.status === 'PAID');
  const unconfirmed = paid.filter((o) => !o.bankConfirmed).map((o) => ({ orderId: o.orderId, partnerId: o.partnerId || 'master', amount: o.amount, utr: o.utr || null, paidAt: o.paidAt }));
  res.json({
    ok: true,
    paidOrders: paid.length,
    paidAmount: Math.round(paid.reduce((a, o) => a + o.amount, 0) * 100) / 100,
    bankConfirmedOrders: paid.filter((o) => o.bankConfirmed).length,
    unconfirmedCount: unconfirmed.length,
    unconfirmed,
    duplicateEvidence: (db.evidence || []).filter((e) => e.status === 'DUPLICATE').length,
    unmatchedEvidence: (db.evidence || []).filter((e) => e.status === 'UNMATCHED').length,
  });
});

// ---------- Settlements CSV ----------
app.get('/api/settlements.csv', requireAuth, requireAdminPerm('finance'), (req, res) => {
  const db = readDb();
  const rows = scopedList(req, db.settlements || []).map((x) => ({
    id: x.id, partnerId: x.partnerId, amount: x.amount, status: x.status, createdAt: x.createdAt, settledAt: x.settledAt || '',
  }));
  res.type('text/csv').set('Content-Disposition', 'attachment; filename="settlements.csv"')
    .send(toCsv(rows, ['id', 'partnerId', 'amount', 'status', 'createdAt', 'settledAt']));
});

// ---------- Suspicious alerts ----------
app.get('/api/alerts', requireAuth, requireAdminPerm(['finance', 'logs', 'support']), (req, res) => {
  res.json({ ok: true, alerts: scopedList(req, readDb().alerts || [], 'partnerId').slice(0, 80) });
});
app.put('/api/alerts/:id/read', requireAuth, requireAdminPerm(['finance', 'logs', 'support']), (req, res) => {
  const db = readDb();
  const a = (db.alerts || []).find((x) => x.id === req.params.id);
  if (!a) return res.status(404).json({ ok: false, error: 'Alert nahi mila' });
  a.read = true;
  writeDb(db);
  res.json({ ok: true, alert: a });
});

// ---------- Backup & recovery ----------
function backupDir() { return path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'backups'); }
function makeAutoBackup() {
  try {
    const dir = backupDir();
    fs.mkdirSync(dir, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(dir, `backup-${ts}.json`);
    fs.writeFileSync(file, JSON.stringify(readDb(), null, 2));
    const files = fs.readdirSync(dir).filter((f) => f.startsWith('backup-')).sort();
    while (files.length > 7) { try { fs.unlinkSync(path.join(dir, files.shift())); } catch {} }
    return file;
  } catch (e) { console.error('auto backup failed:', e.message); return null; }
}

app.get('/api/backup/download', requireMaster, (_req, res) => {
  const db = readDb();
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  res.type('application/json').set('Content-Disposition', `attachment; filename="xpay-backup-${stamp}.json"`).send(JSON.stringify(db, null, 2));
});

app.post('/api/backup/restore', requireMaster, (req, res) => {
  const backup = req.body?.backup;
  if (!backup || !Array.isArray(backup.orders) || !Array.isArray(backup.transactions) || !Array.isArray(backup.partners)) {
    return res.status(400).json({ ok: false, error: 'Backup file sahi nahi hai (orders/transactions/partners arrays chahiye)' });
  }
  const db = readDb();
  logAudit(backup, req.account, 'BACKUP_RESTORED', `orders=${backup.orders.length}`);
  backup.partners ||= []; backup.ledger ||= []; backup.settlements ||= []; backup.refunds ||= [];
  backup.evidence ||= []; backup.devices ||= []; backup.apiLogs ||= []; backup.webhookLogs ||= [];
  backup.auditLogs ||= []; backup.tickets ||= []; backup.emailAccounts ||= []; backup.loginHistory ||= [];
  backup.disputes ||= []; backup.adminUsers ||= []; backup.alerts ||= []; backup.complaints ||= [];
  backup.processedEmailIds ||= [];
  writeDb(backup);
  void db;
  res.json({ ok: true, restored: true, orders: backup.orders.length, note: 'DB restore ho gaya. Purana backup pehle download kar lena chahiye tha — auto backup data/backups me bhi milta hai (VPS par).' });
});

app.get('/api/backup/list', requireMaster, (_req, res) => {
  try {
    const dir = backupDir();
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.startsWith('backup-')).sort().reverse() : [];
    res.json({ ok: true, backups: files });
  } catch { res.json({ ok: true, backups: [] }); }
});

app.post('/api/admin/prune-now', requireMaster, (_req, res) => {
  const db = readDb();
  const days = Number(process.env.RETENTION_DAYS) || 90;
  const before = { apiLogs: (db.apiLogs || []).length, auditLogs: (db.auditLogs || []).length, webhookLogs: (db.webhookLogs || []).length, loginHistory: (db.loginHistory || []).length };
  pruneOld(db, days);
  writeDb(db);
  res.json({ ok: true, retentionDays: days, before, after: { apiLogs: db.apiLogs.length, auditLogs: db.auditLogs.length, webhookLogs: db.webhookLogs.length, loginHistory: db.loginHistory.length } });
});

// ---------- Customer complaints ----------
const COMPLAINT_TYPES = ['payment_not_received', 'utr_verification', 'refund_status', 'other'];
app.post('/api/complaints', (req, res) => {
  const { orderId, name = '', contact = '', issueType = 'other', message = '' } = req.body || {};
  const db = readDb();
  const order = db.orders.find((o) => o.orderId === orderId);
  if (!order) return res.status(404).json({ ok: false, error: 'Order ID galat hai' });
  if (!COMPLAINT_TYPES.includes(issueType) || !String(message).trim()) {
    return res.status(400).json({ ok: false, error: 'Issue type aur message chahiye' });
  }
  db.complaints ||= [];
  const complaint = {
    id: `CMP_${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    orderId: order.orderId, partnerId: order.partnerId || 'master',
    name: String(name).slice(0, 80), contact: String(contact).slice(0, 80),
    issueType, message: String(message).slice(0, 1000),
    status: 'OPEN', reply: '', createdAt: new Date().toISOString(),
  };
  db.complaints.unshift(complaint);
  writeDb(db);
  res.status(201).json({ ok: true, complaintId: complaint.id, note: 'Is reference ko sambhal ke rakho — status isi se check hoga.' });
});

app.get('/api/complaints/track/:id', (req, res) => {
  const c = (readDb().complaints || []).find((x) => x.id === req.params.id);
  if (!c) return res.status(404).json({ ok: false, error: 'Complaint nahi mili' });
  res.json({ ok: true, status: c.status, reply: c.reply || null, issueType: c.issueType, createdAt: c.createdAt });
});

app.get('/api/complaints', requireAuth, (req, res) => {
  res.json({ ok: true, complaints: scopedList(req, readDb().complaints || []).slice(0, 80) });
});

app.put('/api/complaints/:id', requireAuth, requireAdminPerm(['support', 'finance']), (req, res) => {
  const db = readDb();
  const c = (db.complaints || []).find((x) => x.id === req.params.id);
  if (!c) return res.status(404).json({ ok: false, error: 'Complaint nahi mili' });
  if (req.body?.reply !== undefined) c.reply = String(req.body.reply);
  if (req.body?.status) c.status = String(req.body.status).toUpperCase();
  else if (req.body?.reply) c.status = 'REPLIED';
  logAudit(db, req.account, 'COMPLAINT_REPLIED', c.id);
  writeDb(db);
  res.json({ ok: true, complaint: c });
});

// ---------- UTR verification request ----------
app.post('/api/orders/:orderId/verify-utr', requireAuth, (req, res) => {
  const db = readDb();
  const order = db.orders.find((o) => o.orderId === req.params.orderId);
  if (!order) return res.status(404).json({ ok: false, error: 'Order nahi mila' });
  if (req.account.role === 'partner' && (order.partnerId || 'master') !== req.account.id) return res.status(403).json({ ok: false, error: 'Haq nahi hai' });
  const utr = String(req.body?.utr || '').trim();
  if (!utr) return res.status(400).json({ ok: false, error: 'UTR dalo' });
  const evMatch = (db.evidence || []).find((e) => e.utr === utr && e.orderId === order.orderId);
  const txMatch = (db.transactions || []).find((t) => t.utr === utr && t.matchedOrderId === order.orderId);
  const found = evMatch || txMatch;
  res.json({
    ok: true, orderId: order.orderId, utr,
    evidenceFound: Boolean(found),
    amountMatches: found ? Number(found.amount) === order.amount : false,
    bankConfirmed: Boolean(order.bankConfirmed),
    verificationStatus: order.verificationStatus || null,
    note: found ? 'Evidence mila — final confirmation bank/PSP reconciliation se hogi.' : 'Is UTR ka evidence system me nahi mila.',
  });
});

// ---------- UPI account routing analytics ----------
app.get('/api/analytics/upi-accounts', requireAuth, (req, res) => {
  const db = readDb();
  const pid = scopedPartnerId(req) || req.account.id;
  const settings = accountSettings({ role: pid === 'master' ? 'master' : 'partner', id: pid }, db);
  const mine = db.orders.filter((o) => (o.partnerId || 'master') === pid);
  const todayStr = new Date().toDateString();
  const accounts = (settings.upiAccounts || []).map((a) => {
    const list = mine.filter((o) => o.upiAccountId === a.id);
    return {
      ...a,
      ordersToday: list.filter((o) => new Date(o.createdAt).toDateString() === todayStr).length,
      ordersTotal: list.length,
      paidTotal: Math.round(list.filter((o) => o.status === 'PAID').reduce((sum, o) => sum + o.amount, 0) * 100) / 100,
    };
  });
  res.json({ ok: true, primaryUpiId: settings.upiId, accounts });
});

// ---------- Telegram daily summary + bot commands ----------
function summaryTextFor(pid, db) {
  const mine = db.orders.filter((o) => (o.partnerId || 'master') === pid);
  const paid = mine.filter((o) => o.status === 'PAID');
  const total = paid.reduce((a, o) => a + o.amount, 0);
  const startDay = new Date(); startDay.setHours(0, 0, 0, 0);
  const todayPaid = paid.filter((o) => new Date(o.paidAt || o.createdAt) >= startDay);
  return { pid, totalOrders: mine.length, paidOrders: paid.length, totalAmount: Math.round(total * 100) / 100, todayAmount: Math.round(todayPaid.reduce((a, o) => a + o.amount, 0) * 100) / 100, balance: merchantBalance(db, pid) };
}

app.post('/api/telegram/daily-summary', requireAuth, requireAdminPerm('logs'), (_req, res) => {
  const db = readDb();
  const master = summaryTextFor('master', db);
  notifyTelegram(`📊 <b>XPAY Daily Summary (Master)</b>\nOrders: ${master.totalOrders} · Paid: ${master.paidOrders}\nAaj: ₹${master.todayAmount} · Total: ₹${master.totalAmount} · Balance: ₹${master.balance}`).catch(() => {});
  let sent = 0;
  for (const p of db.partners || []) {
    if (!p.telegramChatId || !partnerIsActive(p)) continue;
    const s = summaryTextFor(p.id, db);
    notifyTelegram(`📊 <b>XPAY Daily Summary</b>\nAaj: ₹${s.todayAmount} · Total: ₹${s.totalAmount}\nPaid orders: ${s.paidOrders} · Balance: ₹${s.balance}`, p.telegramChatId).catch(() => {});
    sent++;
  }
  res.json({ ok: true, master, merchantsNotified: sent });
});

app.post('/api/telegram/webhook', async (req, res) => {
  // Telegram webhook: update aata hai {message:{chat:{id}, text}}
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET || '';
  if (secret && req.headers['x-telegram-bot-api-secret-token'] !== secret) return res.status(401).json({ ok: false });
  const msg = req.body?.message;
  const chatId = msg?.chat?.id ? String(msg.chat.id) : null;
  const text = String(msg?.text || '').trim().toLowerCase();
  if (!chatId || !text.startsWith('/')) return res.json({ ok: true, ignored: true });
  const db = readDb();
  const masterChat = process.env.TELEGRAM_CHAT_ID || db.masterSettings?.telegramChatId || '';
  const partner = (db.partners || []).find((p) => String(p.telegramChatId || '') === chatId);
  const isMasterChat = String(masterChat) === chatId;
  if (!isMasterChat && !partner) return res.json({ ok: true, ignored: 'unknown chat' });
  const pid = isMasterChat ? 'master' : partner.id;
  const s = summaryTextFor(pid, db);
  let reply = '';
  if (text.startsWith('/today')) reply = `📊 Aaj ka collection: ₹${s.todayAmount} (${s.paidOrders} paid orders)`;
  else if (text.startsWith('/balance')) reply = `💰 Balance: ₹${s.balance}`;
  else if (text.startsWith('/status')) reply = `Orders: ${s.totalOrders} · Paid: ${s.paidOrders} · Total volume: ₹${s.totalAmount}`;
  else if (text.startsWith('/start') || text.startsWith('/help')) reply = 'XPAY Bot commands:\n/today — aaj ka collection\n/balance — ledger balance\n/status — order summary';
  else reply = 'Unknown command. /help bhejo.';
  notifyTelegram(reply, chatId).catch(() => {});
  res.json({ ok: true, handled: true, command: text.split(' ')[0] });
});

// ---------- Commission report (per merchant) ----------
function commissionRows(db) {
  const merchants = [{ id: 'master', email: ADMIN_EMAIL, businessName: 'Master (XPAY)' }, ...(db.partners || [])];
  return merchants.map((m) => {
    const orders = db.orders.filter((o) => (o.partnerId || 'master') === m.id);
    const paid = orders.filter((o) => o.status === 'PAID');
    const fees = (db.ledger || []).filter((e) => e.partnerId === m.id && e.type === 'FEE').reduce((a, e) => a + Math.abs(e.amount), 0);
    const refunds = (db.refunds || []).filter((r) => r.partnerId === m.id && r.status === 'APPROVED').reduce((a, r) => a + r.amount, 0);
    return {
      partnerId: m.id, email: m.email || '', businessName: m.businessName || m.name || '',
      commissionPercent: m.commissionPercent || 0, fixedFee: m.fixedFee || 0,
      orders: orders.length, paidOrders: paid.length,
      volume: Math.round(paid.reduce((a, o) => a + o.amount, 0) * 100) / 100,
      fees: Math.round(fees * 100) / 100,
      refunds: Math.round(refunds * 100) / 100,
      balance: merchantBalance(db, m.id),
    };
  });
}

app.get('/api/reports/commission', requireAuth, requireAdminPerm('finance'), (_req, res) => {
  res.json({ ok: true, rows: commissionRows(readDb()) });
});

app.get('/api/reports/commission.csv', requireAuth, requireAdminPerm('finance'), (_req, res) => {
  const rows = commissionRows(readDb());
  res.type('text/csv').set('Content-Disposition', 'attachment; filename="commission-report.csv"')
    .send(toCsv(rows, ['partnerId', 'email', 'businessName', 'commissionPercent', 'fixedFee', 'orders', 'paidOrders', 'volume', 'fees', 'refunds', 'balance']));
});

app.get('/api/reconciliation.csv', requireAuth, requireAdminPerm('finance'), (_req, res) => {
  const db = readDb();
  const rows = db.orders.filter((o) => o.status === 'PAID').map((o) => ({
    orderId: o.orderId, partnerId: o.partnerId || 'master', amount: o.amount,
    utr: o.utr || '', bankConfirmed: o.bankConfirmed ? 'YES' : 'NO', paidAt: o.paidAt || '',
  }));
  res.type('text/csv').set('Content-Disposition', 'attachment; filename="reconciliation.csv"')
    .send(toCsv(rows, ['orderId', 'partnerId', 'amount', 'utr', 'bankConfirmed', 'paidAt']));
});

// ---------- PSP / Bank webhook (licensed partner se final confirmation) ----------
app.post('/api/psp/webhook', (req, res) => {
  const secret = process.env.PSP_WEBHOOK_SECRET || '';
  if (!secret) return res.status(503).json({ ok: false, error: 'PSP webhook configured nahi hai (PSP_WEBHOOK_SECRET env set karo)' });
  if (req.headers['x-psp-secret'] !== secret) return res.status(401).json({ ok: false, error: 'Invalid PSP secret' });
  const { orderId, utr, amount } = req.body || {};
  const db = readDb();
  const order = db.orders.find((o) => o.orderId === orderId);
  if (!order) return res.status(404).json({ ok: false, error: 'Order nahi mila' });
  if (amount !== undefined && Number(amount) !== order.amount) {
    return res.status(400).json({ ok: false, error: 'Amount mismatch — PSP amount order amount se alag hai' });
  }
  if (order.status !== 'PAID') {
    return res.status(400).json({ ok: false, error: 'Order PAID evidence pehle hona chahiye, phir bank confirm hoga' });
  }
  order.bankConfirmed = true;
  order.verificationStatus = 'BANK_CONFIRMED';
  order.txStatus = 'SUCCESS';
  order.bankConfirmedAt = new Date().toISOString();
  if (utr) { order.bankUtr = String(utr); order.utr = String(utr); }
  logAudit(db, { email: 'psp-webhook', role: 'psp' }, 'PSP_BANK_CONFIRMED', order.orderId);
  writeDb(db);
  if (order.callbackUrl) {
    fireEventCallback({ url: order.callbackUrl, secret: callbackSecretFor(order, db), payload: { event: 'payment.confirmed', eventId: `evt_conf_${order.orderId}`, orderId: order.orderId, merchantOrderId: order.merchantOrderId || null, amount: order.amount, utr: order.bankUtr || order.utr || null, txStatus: 'SUCCESS', bankConfirmed: true } }).catch(() => {});
  }
  broadcastEvent({ type: 'payment.confirmed', orderId: order.orderId, partnerId: order.partnerId || 'master', amount: order.amount, at: new Date().toISOString() });
  res.json({ ok: true, orderId: order.orderId, txStatus: 'SUCCESS', bankConfirmed: true });
});

// ---------- Webhook test (merchant apni callback URL check kare) ----------
app.post('/api/webhook/test', requireAuth, async (req, res) => {
  const db = readDb();
  const settings = accountSettings(req.account, db);
  const url = req.body?.url || settings.callbackUrl;
  if (!url) return res.status(400).json({ ok: false, error: 'Pehle callback/webhook URL set karo (Settings me) ya body me url bhejo' });
  try { new URL(url); } catch { return res.status(400).json({ ok: false, error: 'URL sahi nahi hai' }); }
  const secret = req.account.role === 'partner'
    ? (process.env.WEBHOOK_SECRET || req.account.partner?.apiSecret || req.account.partner?.apiKey || API_KEY)
    : (process.env.WEBHOOK_SECRET || API_KEY);
  const result = await fireEventCallback({
    url, secret,
    payload: { event: 'test.ping', eventId: `evt_test_${Date.now()}`, message: 'XPAY webhook test — ye sirf connectivity check hai, koi payment nahi hua.', at: new Date().toISOString() },
  });
  const db2 = readDb();
  db2.webhookLogs ||= [];
  db2.webhookLogs.unshift({ id: `WHK_${crypto.randomBytes(4).toString('hex').toUpperCase()}`, orderId: 'TEST', partnerId: req.account.id, url, delivered: result.delivered, attempts: result.attempts, at: new Date().toISOString() });
  writeDb(db2);
  res.json({ ok: true, delivered: result.delivered, attempts: result.attempts, url });
});

// ---------- Sandbox simulate (sirf test; apne order ke liye) ----------
app.post('/api/test/simulate-credit', requireAuth, async (req, res) => {
  const db = readDb();
  const order = db.orders.find((o) => o.orderId === req.body?.orderId);
  if (!order) return res.status(404).json({ ok: false, error: 'Order nahi mila (pehle order banao)' });
  if (req.account.role === 'partner' && (order.partnerId || 'master') !== req.account.id) {
    return res.status(403).json({ ok: false, error: 'Ye order tumhara nahi hai' });
  }
  const parsed = {
    isCredit: true, amount: order.amount, sender: 'Sandbox Test',
    utr: req.body?.utr || `TEST${Date.now()}`, sourceApp: 'Sandbox',
    raw: `Sandbox simulate credit Rs.${order.amount} for ${order.orderId}`,
  };
  return res.json({ ok: true, sandbox: true, ...(await processCredit(parsed, { source: 'sandbox' })) });
});

app.listen(PORT, '0.0.0.0', () => {
  try { const _db = readDb(); if (_db.masterSettings?.orderExpiryMinutes) ORDER_EXPIRY_MINUTES = Number(_db.masterSettings.orderExpiryMinutes) || ORDER_EXPIRY_MINUTES; } catch {}
  setInterval(runAutoSettlements, 60000);
  setInterval(makeAutoBackup, 24 * 60 * 60 * 1000);
  setInterval(() => { try { const db = readDb(); if (pruneOld(db)) writeDb(db); } catch {} }, 24 * 60 * 60 * 1000);
  setInterval(() => {
    try {
      const now = new Date();
      if (now.getHours() !== 21) return;
      const db = readDb();
      const dayKey = now.toDateString();
      if (db.masterSettings?._lastDailySummary === dayKey) return;
      db.masterSettings ||= {};
      db.masterSettings._lastDailySummary = dayKey;
      writeDb(db);
      const m = summaryTextFor('master', db);
      notifyTelegram(`📊 <b>XPAY Daily Summary</b>\nOrders: ${m.totalOrders} · Paid: ${m.paidOrders}\nAaj: ₹${m.todayAmount} · Total: ₹${m.totalAmount}`).catch(() => {});
      for (const p of db.partners || []) {
        if (!p.telegramChatId) continue;
        const s = summaryTextFor(p.id, db);
        notifyTelegram(`📊 <b>XPAY Daily Summary</b>\nAaj: ₹${s.todayAmount} · Paid orders: ${s.paidOrders} · Balance: ₹${s.balance}`, p.telegramChatId).catch(() => {});
      }
    } catch {}
  }, 60000);
  setInterval(() => {
    try { // device offline alert (24h se sync nahi)
      const db0 = readDb();
      const todayKey = new Date().toDateString();
      let changed = false;
      for (const d of db0.devices || []) {
        if (d.revoked || !d.lastSyncAt) continue;
        if (Date.now() - new Date(d.lastSyncAt).getTime() > 24 * 60 * 60 * 1000 && d._offlineAlertDate !== todayKey) {
          d._offlineAlertDate = todayKey; changed = true;
          alertBoth('📱 XPAY Device Offline', [`Device: ${d.id}`, `Merchant: ${d.partnerId}`, `Last sync: ${d.lastSyncAt}`], partnerEmail(db0, d.partnerId));
        }
      }
      if (changed) writeDb(db0);
    } catch {}
    try {
      const db = readDb();
      const before = new Set(db.orders.filter((o) => o.status === 'PENDING').map((o) => o.orderId));
      if (expireOldOrders(db, ORDER_EXPIRY_MINUTES)) {
        const newly = db.orders.filter((o) => o.status === 'EXPIRED' && before.has(o.orderId));
        writeDb(db);
        for (const o of newly.slice(0, 5)) {
          alertBoth('❌ XPAY Payment Failed/Expired', [`Order: ${o.orderId}`, `Amount: ₹${o.amount}`, `Merchant: ${o.partnerId || 'master'}`], partnerEmail(db, o.partnerId || 'master'));
          if (o.callbackUrl) fireEventCallback({ url: o.callbackUrl, secret: callbackSecretFor(o, db), payload: { event: 'payment.failed', eventId: `evt_failed_${o.orderId}`, orderId: o.orderId, merchantOrderId: o.merchantOrderId || null, amount: o.amount, status: 'EXPIRED' } }).catch(() => {});
        }
      }
    } catch {}
  }, 60000);
  console.log(`XPAY Gateway running on http://0.0.0.0:${PORT}`);
  startEmailPoller({ expiryMinutes: ORDER_EXPIRY_MINUTES });
});
