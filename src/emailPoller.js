import crypto from 'node:crypto';
import { ImapFlow } from 'imapflow';
import { parseCreditMessage } from './parser.js';
import { firePaymentCallback } from './callback.js';
import { parseWithAI } from './aiParser.js';
import { expireOldOrders, matchOrderForTransaction, readDb, writeDb } from './store.js';
import { notifyTelegram } from './notify.js';

function addEvidence(db, ev) {
  db.evidence ||= [];
  db.evidence.unshift({ id: `EVD_${crypto.randomBytes(4).toString('hex').toUpperCase()}`, receivedAt: new Date().toISOString(), ...ev });
  if (db.evidence.length > 1000) db.evidence = db.evidence.slice(0, 1000);
}

const FOLDERS_TO_CHECK = ['[Gmail]/Spam', 'INBOX'];

function stripHtml(html) {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#8377;|&rupee;/gi, '₹')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function pollGmailOnce({ user, pass, expiryMinutes = 15, folders = FOLDERS_TO_CHECK, accountId = null }) {
  const client = new ImapFlow({
    host: 'imap.gmail.com',
    port: 993,
    secure: true,
    auth: { user, pass },
    logger: false,
  });

  await client.connect();
  let matchedCount = 0;

  try {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000); // last 24h
    const db = readDb();
    if (!Array.isArray(db.processedEmailIds)) db.processedEmailIds = [];
    let dbChanged = expireOldOrders(db, expiryMinutes);

    let scanned = 0;
    for (const folder of folders) {
      let lock;
      try {
        lock = await client.getMailboxLock(folder);
      } catch {
        continue; // Folder might not exist
      }

      try {
        const uids = await client.search({ since });
        const recentUids = uids.slice(-20); // check up to 20 most recent emails

        for await (const msg of client.fetch(recentUids, { envelope: true, source: true })) {
          const msgId = msg.envelope?.messageId || `${folder}:${msg.uid}`;
          if (db.processedEmailIds.includes(msgId)) continue;
          scanned++;

          const subject = msg.envelope?.subject || '';
          const rawSource = msg.source ? msg.source.toString('utf8') : '';
          const cleanText = stripHtml(rawSource).slice(0, 3000);

          db.processedEmailIds.push(msgId);
          if (db.processedEmailIds.length > 500) {
            db.processedEmailIds = db.processedEmailIds.slice(-300);
          }
          dbChanged = true;

          let parsed = parseCreditMessage({ title: subject, text: cleanText });
          if (!parsed) {
            parsed = await parseWithAI({ title: subject, text: cleanText });
          }
          if (!parsed) continue;

          const txId = `TX_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
          const transaction = {
            txId,
            amount: parsed.amount,
            sender: parsed.sender,
            utr: parsed.utr,
            source: `email:${folder}`,
            raw: `${subject} | ${parsed.raw.slice(0, 200)}`,
            receivedAt: new Date().toISOString(),
            matchedOrderId: null,
          };

          // Dedup: same UTR already matched via SMS/notification -> count once
          if (parsed.utr && db.transactions.some((t) => t.utr === parsed.utr && t.matchedOrderId)) continue;

          const matchedOrder = matchOrderForTransaction(db, transaction);
          transaction.partnerId = matchedOrder?.partnerId || null;
          addEvidence(db, {
            partnerId: matchedOrder?.partnerId || null, orderId: matchedOrder?.orderId || null,
            source: `email:${folder}`, amount: parsed.amount, utr: parsed.utr, sender: parsed.sender,
            status: matchedOrder ? 'MATCHED' : 'UNMATCHED', raw: String(parsed.raw || '').slice(0, 400),
          });
          if (matchedOrder) {
            matchedCount++;
            // writeDb happens below; callback fired after save at loop end via queue
            (db._pendingCallbacks ||= []).push([matchedOrder, transaction]);
          }

          db.transactions.unshift(transaction);
        }
      } finally {
        lock.release();
      }
    }

    const pendingCallbacks = db._pendingCallbacks || [];
    delete db._pendingCallbacks;
    if (accountId) {
      const acc = (db.emailAccounts || []).find((a) => a.id === accountId);
      if (acc) { acc.lastSyncAt = new Date().toISOString(); acc.scanned = (acc.scanned || 0) + scanned; acc.matched = (acc.matched || 0) + matchedCount; acc.status = 'connected'; dbChanged = true; }
    }
    if (dbChanged) {
      writeDb(db);
    }
    for (const [order, tx] of pendingCallbacks) {
      const partner = (db.partners || []).find((x) => x.id === order.partnerId);
      const secret = process.env.WEBHOOK_SECRET || partner?.apiKey || process.env.API_KEY || '';
      firePaymentCallback(order, tx, secret).catch(() => {});
    }
  } finally {
    await client.logout().catch(() => {});
  }

  return { matchedCount };
}

export function startEmailPoller({ expiryMinutes = 15 } = {}) {
  const intervalSec = Number(process.env.EMAIL_POLL_SECONDS) || 15;

  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      // 1) Master env account (purana tareeka)
      const user = process.env.GMAIL_USER;
      const pass = process.env.GMAIL_APP_PASSWORD;
      if (user && pass) {
        await pollGmailOnce({ user, pass, expiryMinutes }).catch((e) => console.error('Email poller (master) error:', e.message));
        dbChangedNote();
      }
      // 2) Per-merchant email accounts (merchant panel se jude hue)
      const db = readDb();
      for (const acc of db.emailAccounts || []) {
        if (acc.status === 'disconnected' || !acc.user || !acc.appPassword) continue;
        const folders = acc.syncSpam === false ? ['INBOX'] : FOLDERS_TO_CHECK;
        await pollGmailOnce({ user: acc.user, pass: acc.appPassword, expiryMinutes, folders, accountId: acc.id })
          .catch((e) => {
            console.error(`Email poller (${acc.user}) error:`, e.message);
            // Roz ek baar alert (spam rokne ke liye)
            try {
              const dbA = readDb();
              const accNow = (dbA.emailAccounts || []).find((a) => a.id === acc.id);
              const todayKey = new Date().toDateString();
              if (accNow && accNow._syncAlertDate !== todayKey) {
                accNow._syncAlertDate = todayKey;
                accNow.status = 'error';
                writeDb(dbA);
                notifyTelegram(`📧 <b>XPAY Email Sync Error</b>\nAccount: ${acc.user}\nError: ${String(e.message).slice(0, 160)}`).catch(() => {});
              }
            } catch {}
          });
      }
    } catch (err) {
      console.error('Email poller error:', err.message);
    } finally {
      running = false;
    }
  };

  console.log(`Email poller chalega har ${intervalSec}s (master env + merchant accounts)`);
  run();
  setInterval(run, intervalSec * 1000);
}

function dbChangedNote() { /* master account writes happen inside pollGmailOnce */ }
