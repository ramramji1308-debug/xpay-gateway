import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'db.json');

const DEFAULT_DB = {
  orders: [],
  transactions: [],
  partners: [],
  masterSettings: null,
  ledger: [],        // har paisa movement ki auditable entry
  settlements: [],
  refunds: [],
  evidence: [],      // SMS/notification/email verification evidence
  devices: [],       // registered capture APK devices
  apiLogs: [],
  webhookLogs: [],
  auditLogs: [],
  tickets: [],
  emailAccounts: [],
  loginHistory: [],
  disputes: [],
  adminUsers: [],
  alerts: [],
  complaints: [],
};

function ensureDb() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DB_PATH)) {
    fs.writeFileSync(DB_PATH, JSON.stringify(DEFAULT_DB, null, 2));
  }
}

export function readDb() {
  ensureDb();
  try {
    const raw = fs.readFileSync(DB_PATH, 'utf-8');
    const db = JSON.parse(raw);
    // migrate older db files
    db.orders ||= [];
    db.transactions ||= [];
    db.partners ||= [];
    db.ledger ||= [];
    db.settlements ||= [];
    db.refunds ||= [];
    db.evidence ||= [];
    db.devices ||= [];
    db.apiLogs ||= [];
    db.webhookLogs ||= [];
    db.auditLogs ||= [];
    db.tickets ||= [];
    db.emailAccounts ||= [];
    db.loginHistory ||= [];
    db.disputes ||= [];
    db.adminUsers ||= [];
    db.alerts ||= [];
    db.complaints ||= [];
    return db;
  } catch {
    return { ...DEFAULT_DB };
  }
}

export function writeDb(db) {
  ensureDb();
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
}

export function expireOldOrders(db, expiryMinutes = 5) {
  const now = Date.now();
  const cutoff = expiryMinutes * 60 * 1000;
  let changed = false;

  for (const order of db.orders) {
    if (order.status === 'PENDING' && now - new Date(order.createdAt).getTime() > cutoff) {
      order.status = 'EXPIRED';
      order.txStatus = 'EXPIRED';
      changed = true;
    }
  }
  return changed;
}

function recordPaymentLedger(db, order, transaction) {
  if (transaction.utr) order.utr = transaction.utr;
  order.verificationStatus = 'EVIDENCE_MATCHED';
  // Weak evidence: na UTR, na session-id (orderId) raw me -> sahi-match par bhi Manual Review
  const rawUpper = (transaction.raw || '').toUpperCase();
  const hasSessionId = rawUpper.includes(order.orderId);
  order.evidenceStrength = transaction.utr && hasSessionId ? 'STRONG' : (transaction.utr || hasSessionId ? 'MEDIUM' : 'WEAK');
  order.txStatus = order.evidenceStrength === 'WEAK' ? 'MANUAL_REVIEW' : 'EVIDENCE_RECEIVED';
  if (order.bankConfirmed === undefined) order.bankConfirmed = false;
  if (order.ledgerRecorded) return;
  order.ledgerRecorded = true;
  const partner = (db.partners || []).find((p) => p.id === order.partnerId);
  const pct = Number(partner?.commissionPercent) || 0;
  const fixed = Number(partner?.fixedFee) || 0;
  let fee = Math.round((order.amount * pct / 100 + fixed) * 100) / 100;
  if (fee > order.amount) fee = order.amount;
  const now = new Date().toISOString();
  db.ledger.unshift({
    id: `LED_${Math.random().toString(16).slice(2, 10).toUpperCase()}`, partnerId: order.partnerId || 'master',
    orderId: order.orderId, upiAccountId: order.upiAccountId || null, type: 'CREDIT', amount: order.amount, fee: 0, utr: transaction.utr || null, createdAt: now,
  });
  if (fee > 0) {
    db.ledger.unshift({
      id: `LED_${Math.random().toString(16).slice(2, 10).toUpperCase()}`, partnerId: order.partnerId || 'master',
      orderId: order.orderId, upiAccountId: order.upiAccountId || null, type: 'FEE', amount: -fee, fee, utr: transaction.utr || null, createdAt: now,
    });
  }
  order.feeCharged = fee;
}

/**
 * Matches an incoming credit amount against the oldest PENDING order first.
 * If none is PENDING, checks recently EXPIRED orders (last 30 mins) so late payments aren't lost.
 */
export function matchOrderForTransaction(db, transaction) {
  const amt = transaction.amount;
  const rawUpper = (transaction.raw || '').toUpperCase();

  const timeOk = (o) => {
    const txTime = new Date(transaction.receivedAt || Date.now()).getTime();
    const created = new Date(o.createdAt).getTime();
    return txTime >= created - 2 * 60 * 1000; // evidence order se pehle (15m) ka ho to dusra payment hai
  };

  // Priority 1: Direct session/orderId match if UPI note (tn) appeared in notification/email
  const idMatch = rawUpper.match(/(?:FAM|XPAY)_[A-F0-9]{8}/);
  if (idMatch) {
    const directOrder = db.orders.find(
      (o) =>
        o.orderId === idMatch[0] &&
        (o.status === 'PENDING' || o.status === 'EXPIRED') &&
        Math.abs(o.amount - amt) < 0.01 && timeOk(o)
    );
    if (directOrder) {
      directOrder.latePayment = directOrder.status === 'EXPIRED';
      directOrder.status = 'PAID';
      directOrder.paidAt = transaction.receivedAt;
      directOrder.transactionId = transaction.txId;
      transaction.matchedOrderId = directOrder.orderId;
      recordPaymentLedger(db, directOrder, transaction);
      return directOrder;
    }
  }

  // Priority 2: Match oldest PENDING order with exact amount
  const pendingOrder = [...db.orders]
    .reverse()
    .find((o) => o.status === 'PENDING' && Math.abs(o.amount - amt) < 0.01 && timeOk(o));

  if (pendingOrder) {
    pendingOrder.status = 'PAID';
    pendingOrder.paidAt = transaction.receivedAt;
    pendingOrder.transactionId = transaction.txId;
    pendingOrder.latePayment = false;
    transaction.matchedOrderId = pendingOrder.orderId;
    recordPaymentLedger(db, pendingOrder, transaction);
    return pendingOrder;
  }

  const lateCutoff = Date.now() - 30 * 60 * 1000;
  const expiredOrder = db.orders.find(
    (o) =>
      o.status === 'EXPIRED' &&
      Math.abs(o.amount - amt) < 0.01 && timeOk(o) &&
      new Date(o.createdAt).getTime() >= lateCutoff
  );

  if (expiredOrder) {
    expiredOrder.status = 'PAID';
    expiredOrder.paidAt = transaction.receivedAt;
    expiredOrder.transactionId = transaction.txId;
    expiredOrder.latePayment = true;
    transaction.matchedOrderId = expiredOrder.orderId;
    recordPaymentLedger(db, expiredOrder, transaction);
    return expiredOrder;
  }

  return null;
}
