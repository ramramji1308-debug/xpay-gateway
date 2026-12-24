/** Optional Telegram alerts (TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID env set karo to active). */
export async function notifyTelegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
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

export function notifyPaymentPaid(order, transaction) {
  const lines = [
    '💰 <b>XPAY Payment PAID</b>',
    `Order: <code>${order.orderId}</code>`,
    `Amount: ₹${order.amount}`,
    `Merchant: ${order.partnerId || 'master'}`,
    transaction?.utr ? `UTR: <code>${transaction.utr}</code>` : null,
    transaction?.sender ? `From: ${transaction.sender}` : null,
    `Source: ${transaction?.source || 'unknown'}`,
  ].filter(Boolean).join('\n');
  notifyTelegram(lines).catch(() => {});
}
