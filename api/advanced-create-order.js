import crypto from 'node:crypto';

const PRODUCT = 'truthloop_advanced_pre_due_diligence';
const PRICES = Object.freeze({ INR: 195000, USD: 4900 }); // paise / cents
const ALLOWED_ORIGINS = new Set(['https://truthloop.in', 'https://www.truthloop.in']);

function send(res, status, body) {
  res.status(status).json(body);
}
function setCors(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Cache-Control', 'no-store');
}
function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing server environment variable: ${name}`);
  return value;
}
function getBearer(req) {
  const value = req.headers.authorization || '';
  const match = value.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}
async function verifySupabaseUser(accessToken) {
  const url = requiredEnv('SUPABASE_URL').replace(/\/$/, '');
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!publishableKey) throw new Error('Missing SUPABASE_PUBLISHABLE_KEY (or SUPABASE_ANON_KEY)');
  const response = await fetch(`${url}/auth/v1/user`, {
    headers: { apikey: publishableKey, Authorization: `Bearer ${accessToken}` }
  });
  if (!response.ok) return null;
  const user = await response.json();
  if (!user?.id || !user?.email || !user?.email_confirmed_at) return null;
  return user;
}
function countryCurrency(req, body) {
  const country = String(req.headers['x-vercel-ip-country'] || '').toUpperCase();
  const expected = country === 'IN' ? 'INR' : 'USD';
  if (body.currency && String(body.currency).toUpperCase() !== expected) return null;
  return expected;
}

export default async function handler(req, res) {
  setCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });

  try {
    const accessToken = getBearer(req);
    if (!accessToken) return send(res, 401, { ok: false, error: 'AUTH_REQUIRED' });
    const user = await verifySupabaseUser(accessToken);
    if (!user) return send(res, 401, { ok: false, error: 'AUTH_INVALID_OR_EMAIL_UNVERIFIED' });

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const currency = countryCurrency(req, body);
    if (!currency) return send(res, 400, { ok: false, error: 'CURRENCY_COUNTRY_MISMATCH' });
    const amount = PRICES[currency];
    const investigationId = typeof body.investigation_id === 'string' ? body.investigation_id : null;
    if (investigationId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(investigationId)) {
      return send(res, 400, { ok: false, error: 'INVALID_INVESTIGATION_ID' });
    }

    const keyId = requiredEnv('RAZORPAY_KEY_ID');
    const keySecret = requiredEnv('RAZORPAY_KEY_SECRET');
    const receipt = `tla_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
    const orderResponse = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        amount,
        currency,
        receipt,
        notes: {
          product: PRODUCT,
          user_id: user.id,
          investigation_id: investigationId || '',
          receipt
        }
      })
    });
    const order = await orderResponse.json().catch(() => ({}));
    if (!orderResponse.ok || !order.id) {
      return send(res, 502, { ok: false, error: 'RAZORPAY_ORDER_CREATION_FAILED' });
    }

    const supabaseUrl = requiredEnv('SUPABASE_URL').replace(/\/$/, '');
    const serviceKey = requiredEnv('SUPABASE_SERVICE_ROLE_KEY');
    const dbResponse = await fetch(`${supabaseUrl}/rest/v1/advanced_payment_intents`, {
      method: 'POST',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation'
      },
      body: JSON.stringify({
        user_id: user.id,
        investigation_id: investigationId,
        razorpay_order_id: order.id,
        amount,
        currency,
        product: PRODUCT,
        status: 'created',
        receipt
      })
    });
    if (!dbResponse.ok) {
      // Do not return a usable checkout order unless its ownership record is durable.
      return send(res, 503, { ok: false, error: 'PAYMENT_RECORD_NOT_SAVED' });
    }

    return send(res, 200, {
      ok: true,
      order_id: order.id,
      amount,
      currency,
      key_id: keyId,
      product: PRODUCT,
      investigation_id: investigationId
    });
  } catch (error) {
    console.error('ADVANCED_CREATE_ORDER_ERROR', error?.message || 'unknown');
    return send(res, 500, { ok: false, error: 'ADVANCED_ORDER_SERVICE_UNAVAILABLE' });
  }
}
