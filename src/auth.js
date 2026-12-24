import crypto from 'node:crypto';

/** Password hashing (scrypt) + HMAC login tokens. No external deps. */

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const candidate = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

function tokenSecret() {
  return process.env.AUTH_SECRET || process.env.WEBHOOK_SECRET || process.env.API_KEY || 'changeme-insecure-dev-secret';
}

/** Token format: base64url(payload).hmacHex — valid 24 hours (refresh se slide hota hai). */
export function makeToken({ sub, role, email }) {
  const payload = Buffer.from(JSON.stringify({
    sub, role, email,
    exp: Date.now() + 24 * 60 * 60 * 1000,
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', tokenSecret()).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

// ---- TOTP 2FA (RFC 6238, HMAC-SHA1) ----
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function totpSecret() {
  const bytes = crypto.randomBytes(20);
  let out = '';
  let bits = 0, value = 0;
  for (const b of bytes) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function hotp(secretB32, counter) {
  // base32 decode
  let bits = 0, value = 0; const bytes = [];
  for (const ch of secretB32.replace(/=+$/, '').toUpperCase()) {
    const idx = B32.indexOf(ch); if (idx < 0) continue;
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', Buffer.from(bytes)).update(buf).digest();
  const offset = hmac[19] & 0x0f;
  const code = ((hmac[offset] & 0x7f) << 24) | ((hmac[offset + 1] & 0xff) << 16) | ((hmac[offset + 2] & 0xff) << 8) | (hmac[offset + 3] & 0xff);
  return String(code % 1000000).padStart(6, '0');
}
export function verifyTotp(secret, code) {
  if (!secret || !/^\d{6}$/.test(String(code || '').trim())) return false;
  const counter = Math.floor(Date.now() / 1000 / 30);
  return [counter - 1, counter, counter + 1].some((c) => hotp(secret, c) === String(code).trim());
}
export function otpauthUrl(secret, email, issuer = 'XPAY') {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(email)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`;
}

export function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', tokenSecret()).update(payload).digest('hex');
  const a = Buffer.from(sig || ''), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.exp || Date.now() > data.exp) return null;
    return data;
  } catch {
    return null;
  }
}
