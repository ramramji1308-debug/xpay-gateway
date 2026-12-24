/**
 * Notifications — har channel env-configured provider par hi chalta hai:
 *  - Telegram: TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID
 *  - Email:    RESEND_API_KEY + EMAIL_FROM (Resend API) — nahi ho to skip
 *  - SMS:      MSG91_AUTH_KEY + MSG91_SENDER_ID (MSG91 flow API) — nahi ho to skip
 * Bina keys ke koi fake "sent" claim nahi hota; sirf log me skip dikhta hai.
 */

export async function notifyTelegram(text, chatIdOverride) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = chatIdOverride || process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return { sent: false, reason: 'telegram-not-configured' };
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' }),
      signal: AbortSignal.timeout(8000),
    });
    return { sent: res.ok };
  } catch (err) {
    console.error('Telegram notify failed:', err.message);
    return { sent: false, reason: err.message };
  }
}

export async function sendEmail({ to, subject, html, text }) {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!key || !from || !to) return { sent: false, reason: 'email-not-configured' };
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject, html: html || text, text }),
      signal: AbortSignal.timeout(10000),
    });
    return { sent: res.ok, status: res.status };
  } catch (err) {
    console.error('Email notify failed:', err.message);
    return { sent: false, reason: err.message };
  }
}

export async function sendSms({ phone, message }) {
  const key = process.env.MSG91_AUTH_KEY;
  const sender = process.env.MSG91_SENDER_ID;
  if (!key || !sender || !phone) return { sent: false, reason: 'sms-not-configured' };
  const mobile = String(phone).replace(/\D/g, '').slice(-10);
  if (mobile.length !== 10) return { sent: false, reason: 'invalid-phone' };
  try {
    const url = `https://api.msg91.com/api/v5/flow/?authkey=${encodeURIComponent(key)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ flow_id: process.env.MSG91_FLOW_ID || '', sender, mobiles: `91${mobile}`, message }),
      signal: AbortSignal.timeout(10000),
    });
    return { sent: res.ok, status: res.status };
  } catch (err) {
    console.error('SMS notify failed:', err.message);
    return { sent: false, reason: err.message };
  }
}

export function notifyPaymentPaid(order, transaction, recipient = {}) {
  const prefs = recipient.prefs || {};
  const lines = [
    '💰 <b>XPAY Payment PAID</b>',
    `Order: <code>${order.orderId}</code>`,
    `Amount: ₹${order.amount}`,
    `Merchant: ${order.partnerId || 'master'}`,
    transaction?.utr ? `UTR: <code>${transaction.utr}</code>` : null,
    transaction?.sender ? `From: ${transaction.sender}` : null,
    `Source: ${transaction?.source || 'unknown'}`,
  ].filter(Boolean).join('\n');

  if (prefs.telegram !== false) {
    notifyTelegram(lines).catch(() => {});
    if (recipient.telegramChatId && String(recipient.telegramChatId) !== String(process.env.TELEGRAM_CHAT_ID || '')) {
      notifyTelegram(lines, recipient.telegramChatId).catch(() => {});
    }
  }
  if (prefs.email !== false && recipient.email) {
    sendEmail({
      to: recipient.email,
      subject: `XPAY Payment Received ₹${order.amount} — ${order.orderId}`,
      text: `Payment mil gaya.\nOrder: ${order.orderId}\nAmount: Rs.${order.amount}\nUTR: ${transaction?.utr || '-'}\nFrom: ${transaction?.sender || '-'}`,
    }).catch(() => {});
  }
  if (prefs.sms !== false && recipient.phone) {
    sendSms({
      phone: recipient.phone,
      message: `XPAY: Payment received Rs.${order.amount} for order ${order.orderId}${transaction?.utr ? ' UTR ' + transaction.utr : ''}.`,
    }).catch(() => {});
  }
}

export function notifySimple(title, lines) {
  return notifyTelegram(`${title}\n${(lines || []).filter(Boolean).join('\n')}`).catch(() => {});
}
