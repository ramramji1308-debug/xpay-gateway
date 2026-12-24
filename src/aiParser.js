const DEFAULT_MODELS = [
  'claude-haiku-5.5',
  'gpt-6-luna',
  'glm-5.3-flash',
  'deepseek-v4.1-flash-1017',
];

const FREEMODEL_URL = 'https://freemodel.in/v1/chat/completions';

function getApiKeys() {
  const raw = process.env.FREEMODEL_API_KEYS || process.env.FREEMODEL_API_KEY || '';
  return raw
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
}

function getModels() {
  const raw = process.env.FREEMODEL_MODELS || '';
  const list = raw
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
  return list.length > 0 ? list : DEFAULT_MODELS;
}

/**
 * Fallback AI parser using freemodel.in (Claude Haiku 5.5 primary + low-token fallbacks).
 * Only called when regex parser returns null on payment-like messages.
 */
export async function parseWithAI({ title = '', text = '' }) {
  const keys = getApiKeys();
  if (keys.length === 0) return null;

  const combined = `${title} ${text}`.replace(/\s+/g, ' ').trim();
  if (!combined) return null;

  // Quick pre-filter so we don't waste tokens on unrelated spam/promos
  const hintWords = ['₹', 'rs', 'inr', 'upi', 'fam', 'credited', 'received', 'payment', 'paid', 'utr'];
  const lower = combined.toLowerCase();
  if (!hintWords.some((w) => lower.includes(w))) {
    return null;
  }

  const models = getModels();
  const prompt = `Extract JSON {"isCredit":boolean,"amount":number|null,"sender":string|null,"utr":string|null} from this Indian UPI/FamApp message. Set isCredit=true ONLY if money was received/credited (false for debits, OTPs, promos, failed/requests). Return ONLY raw JSON.\nMessage: ${combined.slice(0, 600)}`;

  for (const model of models) {
    for (const key of keys) {
      try {
        const res = await fetch(FREEMODEL_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: prompt }],
            max_tokens: 90,
            temperature: 0,
          }),
          signal: AbortSignal.timeout(12000),
        });

        if (!res.ok) continue;
        const data = await res.json();
        const rawOut = data.choices?.[0]?.message?.content || '';
        const jsonMatch = rawOut.match(/\{[\s\S]*\}/);
        if (!jsonMatch) continue;

        const parsed = JSON.parse(jsonMatch[0]);
        if (!parsed.isCredit) return null;

        const amount = Number(parsed.amount);
        if (!Number.isFinite(amount) || amount <= 0) return null;

        return {
          isCredit: true,
          amount: Math.round(amount * 100) / 100,
          sender: parsed.sender || null,
          utr: parsed.utr || null,
          aiModel: model,
          raw: combined,
        };
      } catch {
        // Try next key/model
      }
    }
  }

  return null;
}
