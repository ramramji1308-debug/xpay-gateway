/**
 * Parses incoming credit messages from any Indian UPI source:
 * FamPay/FamApp, Google Pay, PhonePe, Paytm, BharatPe, BHIM and bank SMS/email alerts.
 * Returns { isCredit, amount, sender, utr, sourceApp, raw } or null if not an incoming credit.
 */

export const KNOWN_UPI_PACKAGES = {
  'com.fampay.in': 'FamApp',
  'com.google.android.apps.nbu.paisa': 'Google Pay',
  'com.phonepe.app': 'PhonePe',
  'net.one97.paytm': 'Paytm',
  'com.paytm.paytm': 'Paytm',
  'in.bharatpe.bharatpe': 'BharatPe',
  'npci.upi.myupi': 'BHIM',
  'in.org.npci.upi.onboarding': 'BHIM',
};

const DEBIT_KEYWORDS = [
  'you sent', 'you have sent', 'you paid', 'paid to', 'debited', 'deducted',
  'payment failed', 'transaction failed', 'declined', 'requested', 'requesting',
  'collect request', 'you have paid', 'sent to', 'payment of rs', 'bill payment',
  'recharge', 'otp', 'verification code',
];

const CREDIT_KEYWORDS = [
  'received', 'credited', 'sent you', 'paid you', 'added to your account',
  'added to a/c', 'got ₹', 'got rs', 'money received', 'payment received',
  'successfully received', 'has been credited', 'a/c credited', 'wave received',
];

function extractAmount(combined) {
  // ₹100, Rs. 100, INR 100, Rs100.00 ...
  let m = combined.match(/(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d{1,2})?)/i);
  // ...100.00 credited / 100 Rs received (suffix form used in some bank SMS)
  if (!m) m = combined.match(/([\d,]+(?:\.\d{1,2})?)\s*(?:rs\.?|inr|₹)/i);
  if (!m) return null;
  const amount = parseFloat(m[1].replace(/,/g, ''));
  return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : null;
}

function extractUtr(combined) {
  // Explicit UTR / Ref no.
  let m = combined.match(/(?:utr|upi\s*ref(?:erence)?\s*(?:no\.?)?|ref(?:erence)?\s*(?:no\.?)?)[:\s#-]*([A-Za-z0-9]{8,22})/i);
  if (m) return m[1].trim();
  // Bank SMS style: UPI/512345678901/NAME/BANK/... (12-digit UPI reference)
  m = combined.match(/upi\/(\d{12})\//i);
  if (m) return m[1];
  // Bare 22-char UTR often printed at end of SMS
  m = combined.match(/\b([A-Z0-9]{22})\b/i);
  if (m) return m[1];
  return null;
}

function extractSender(combined) {
  // "from Rahul Sharma", "from RAHUL S / UPI..."
  let m = combined.match(/from\s+([A-Za-z][A-Za-z0-9 ._-]{1,40}?)(?:\s+(?:on|via|for|utr|ref|upi|using)|\/|[,!.]|$)/i);
  if (m) return m[1].trim();
  // SMS style: .../RAHUL SHARMA/HDFC/...
  m = combined.match(/upi\/\d{12}\/([A-Za-z][A-Za-z0-9 ._'-]{1,40})\//i);
  if (m) return m[1].trim();
  return null;
}

export function parseCreditMessage({ title = '', text = '', packageName = '', sender = '' } = {}) {
  const parts = [title, sender && sender !== title ? sender : '', text].filter(Boolean);
  const combined = parts.join(' ').replace(/\s+/g, ' ').trim();
  if (!combined) return null;

  const lower = combined.toLowerCase();

  // Ignore outgoing / failed / request / promo messages.
  // ("you sent" etc. anywhere = debit, even if the word "received" also appears.)
  if (DEBIT_KEYWORDS.some((kw) => lower.includes(kw))) return null;

  const isCredit = CREDIT_KEYWORDS.some((kw) => lower.includes(kw));
  if (!isCredit) return null;

  const amount = extractAmount(combined);
  if (!amount) return null;

  return {
    isCredit: true,
    amount,
    sender: extractSender(combined) || (sender && !/^[A-Z]{2}-/i.test(sender) ? sender : null),
    utr: extractUtr(combined),
    sourceApp: KNOWN_UPI_PACKAGES[packageName] || packageName || null,
    raw: combined,
  };
}

// Backwards-compatible name used by the original FamApp-only code.
export function parseFamNotification(input) {
  return parseCreditMessage(input);
}
