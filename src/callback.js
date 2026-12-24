import crypto from 'node:crypto';

/**
 * Merchant server-to-server callback (like PhonePe/Paytm "callback URL").
 * POSTs payment.paid to the order's callbackUrl with an HMAC-SHA256 signature
 * in the x-gateway-signature header so the merchant server can trust it.
 */
export function signPayload(rawBody, secret) {
  if (!secret) return '';
  return 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

/** Generic signed event (refund.approved, settlement.settled, …) merchant callbackUrl par. */
export async function fireEventCallback({ url, payload, secret }) {
  if (!url) return { delivered: false, attempts: 0, reason: 'no-callback-url' };
  const rawBody = JSON.stringify(payload);
  const signature = signPayload(rawBody, secret || process.env.WEBHOOK_SECRET || process.env.API_KEY || '');
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-gateway-event': payload.event, 'x-gateway-signature': signature },
        body: rawBody,
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) return { delivered: true, attempts: attempt };
    } catch {}
    if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 1500));
  }
  return { delivered: false, attempts: 3 };
}

export async function firePaymentCallback(order, transaction, secret) {
  const url = order?.callbackUrl;
  if (!url || order.status !== 'PAID') return { delivered: false, reason: 'no-callback-url-or-not-paid' };

  const payload = {
    event: 'payment.paid',
    eventId: `evt_${order.orderId}_${transaction?.txId || order.transactionId || ''}`,
    bankConfirmed: Boolean(order.bankConfirmed),
    verificationStatus: order.verificationStatus || null,
    txStatus: order.txStatus || null,
    orderId: order.orderId,
    merchantOrderId: order.merchantOrderId || null,
    status: 'PAID',
    amount: order.amount,
    baseAmount: order.baseAmount ?? order.amount,
    paid: true,
    latePayment: Boolean(order.latePayment),
    transactionId: order.transactionId,
    utr: transaction?.utr || null,
    sender: transaction?.sender || null,
    paidAt: order.paidAt,
    metadata: order.metadata || {},
  };
  const rawBody = JSON.stringify(payload);
  const signature = signPayload(rawBody, secret || process.env.WEBHOOK_SECRET || process.env.API_KEY || '');

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-gateway-event': 'payment.paid',
          'x-gateway-signature': signature,
        },
        body: rawBody,
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) return { delivered: true, attempts: attempt };
      console.error(`Callback ${order.orderId} attempt ${attempt} failed: HTTP ${res.status}`);
    } catch (err) {
      console.error(`Callback ${order.orderId} attempt ${attempt} failed:`, err.message);
    }
    if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 2000));
  }
  return { delivered: false, attempts: 3 };
}
