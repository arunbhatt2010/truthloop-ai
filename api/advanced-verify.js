import crypto from 'node:crypto';

const PRODUCT = 'truthloop_advanced_pre_due_diligence';
const PRICES = Object.freeze({ INR: 195000, USD: 4900 });
const ALLOWED_ORIGINS = new Set(['https://truthloop.in', 'https://www.truthloop.in']);

function send(res, status, body) { return res.status(status).json(body); }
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
function bearer(req) {
  const match = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}
async function authUser(token) {
  const base = requiredEnv('SUPABASE_URL').replace(/\/$/, '');
  const publishable = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!publishable) throw new Error('Missing Supabase publishable/anon key');
  const r = await fetch(`${base}/auth/v1/user`, { headers: { apikey: publishable, Authorization: `Bearer ${token}` } });
  if (!r.ok) return null;
  const u = await r.json();
  return u?.id && u?.email_confirmed_at ? u : null;
}
function safeEqualHex(a, b) {
  if (!/^[a-f0-9]{64}$/i.test(a || '') || !/^[a-f0-9]{64}$/i.test(b || '')) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}
async function razorpayGet(path, keyId, secret) {
  const r = await fetch(`https://api.razorpay.com/v1/${path}`, {
    headers: { Authorization: `Basic ${Buffer.from(`${keyId}:${secret}`).toString('base64')}` }
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('RAZORPAY_LOOKUP_FAILED');
  return data;
}
async function supabaseRequest(path, method, serviceKey, body, prefer = 'return=representation', operation = 'supabase_request') {
  const base = requiredEnv('SUPABASE_URL').replace(/\/$/, '');
  const r = await fetch(`${base}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      Prefer: prefer
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const responseText = await r.text();
  let data = [];
  if (responseText) {
    try { data = JSON.parse(responseText); }
    catch { data = []; }
  }
  if (!r.ok) {
    // Keep diagnostics useful without logging request bodies, credentials, or full URLs.
    const errorCode = typeof data?.code === 'string' ? data.code.slice(0, 80) : 'UNKNOWN';
    const errorMessage = typeof data?.message === 'string'
      ? data.message.replace(/[\r\n]+/g, ' ').slice(0, 240)
      : 'No Supabase error message returned';
    const errorDetails = typeof data?.details === 'string'
      ? data.details.replace(/[\r\n]+/g, ' ').slice(0, 160)
      : '';
    throw new Error(`SUPABASE_REQUEST_FAILED operation=${operation} status=${r.status} code=${errorCode} message=${errorMessage}${errorDetails ? ` details=${errorDetails}` : ''}`);
  }
  return data;
}

async function runRetentionCleanup(req, res) {
  const expectedSecret = process.env.CRON_SECRET || '';
  const supplied = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  const suppliedBytes = Buffer.from(supplied);
  const expectedBytes = Buffer.from(expectedSecret);
  if (!expectedSecret || !supplied || suppliedBytes.length !== expectedBytes.length ||
      !crypto.timingSafeEqual(suppliedBytes, expectedBytes)) {
    return send(res, 401, { ok: false, error: 'CRON_AUTH_REQUIRED' });
  }
  const serviceKey = requiredEnv('SUPABASE_SERVICE_ROLE_KEY');
  const base = requiredEnv('SUPABASE_URL').replace(/\/$/, '');
  const now = new Date().toISOString();
  const due = await supabaseRequest(
    `advanced_investigations?select=id,user_id,deck_object_path&delete_after=lte.${encodeURIComponent(now)}&deletion_state=in.(scheduled,deletion_failed,deleting)&limit=100`,
    'GET', serviceKey, undefined, 'return=representation'
  );
  let deleted = 0;
  let failed = 0;
  for (const item of Array.isArray(due) ? due : []) {
    try {
      await supabaseRequest(
        `advanced_investigations?id=eq.${encodeURIComponent(item.id)}&deletion_state=in.(scheduled,deletion_failed)`,
        'PATCH', serviceKey, { deletion_state: 'deleting' }
      );
      const objectPath = String(item.deck_object_path || '');
      if (objectPath && objectPath.startsWith(`${item.user_id}/${item.id}/`)) {
        const encodedPath = objectPath.split('/').map(encodeURIComponent).join('/');
        const removeResponse = await fetch(`${base}/storage/v1/object/truthloop-advanced-private/${encodedPath}`, {
          method: 'DELETE',
          headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` }
        });
        if (!removeResponse.ok && removeResponse.status !== 404) throw new Error('PRIVATE_DECK_DELETE_FAILED');
      }
      await supabaseRequest(
        `advanced_payment_intents?investigation_id=eq.${encodeURIComponent(item.id)}`,
        'PATCH', serviceKey,
        { investigation_id: null, deleted_investigation_at: now },
        'return=representation',
        'retention_payment_unlink'
      );
      await supabaseRequest(
        `advanced_reports?investigation_id=eq.${encodeURIComponent(item.id)}`,
        'DELETE', serviceKey, undefined, 'return=minimal'
      );
      await supabaseRequest(
        `advanced_investigations?id=eq.${encodeURIComponent(item.id)}`,
        'DELETE', serviceKey, undefined, 'return=minimal'
      );
      deleted += 1;
    } catch (error) {
      failed += 1;
      console.error('ADVANCED_RETENTION_DELETE_FAILED', JSON.stringify({ investigationId: item.id, error: error?.message || 'unknown' }));
      await supabaseRequest(
        `advanced_investigations?id=eq.${encodeURIComponent(item.id)}`,
        'PATCH', serviceKey, { deletion_state: 'deletion_failed' }
      ).catch(() => {});
    }
  }
  return send(res, 200, { ok: true, scanned: Array.isArray(due) ? due.length : 0, deleted, failed, ran_at: now });
}

export default async function handler(req, res) {
  setCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method === 'GET' && String(req.query?.task || '') === 'retention') return runRetentionCleanup(req, res);
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });

  try {
    const token = bearer(req);
    if (!token) return send(res, 401, { ok: false, error: 'AUTH_REQUIRED' });
    const user = await authUser(token);
    if (!user) return send(res, 401, { ok: false, error: 'AUTH_INVALID_OR_EMAIL_UNVERIFIED' });

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const orderId = String(body.razorpay_order_id || '');
    const paymentId = String(body.razorpay_payment_id || '');
    const signature = String(body.razorpay_signature || '');
    if (!/^order_[A-Za-z0-9]+$/.test(orderId) || !/^pay_[A-Za-z0-9]+$/.test(paymentId)) {
      return send(res, 400, { ok: false, error: 'INVALID_PAYMENT_DETAILS' });
    }

    const keyId = requiredEnv('RAZORPAY_KEY_ID');
    const keySecret = requiredEnv('RAZORPAY_KEY_SECRET');
    const expected = crypto.createHmac('sha256', keySecret).update(`${orderId}|${paymentId}`).digest('hex');
    if (!safeEqualHex(signature, expected)) return send(res, 400, { ok: false, error: 'INVALID_PAYMENT_SIGNATURE' });

    const serviceKey = requiredEnv('SUPABASE_SERVICE_ROLE_KEY');
    const rows = await supabaseRequest(
      `advanced_payment_intents?select=id,user_id,investigation_id,razorpay_order_id,amount,currency,product,status,razorpay_payment_id&razorpay_order_id=eq.${encodeURIComponent(orderId)}&user_id=eq.${encodeURIComponent(user.id)}&limit=1`,
      'GET', serviceKey, undefined, 'return=representation'
    );
    const intent = Array.isArray(rows) ? rows[0] : null;
    if (!intent || intent.product !== PRODUCT) return send(res, 404, { ok: false, error: 'PAYMENT_ORDER_NOT_FOUND_FOR_ACCOUNT' });
    if (!Object.prototype.hasOwnProperty.call(PRICES, intent.currency) || intent.amount !== PRICES[intent.currency]) {
      return send(res, 400, { ok: false, error: 'PAYMENT_AMOUNT_CONFIGURATION_MISMATCH' });
    }

    const [order, payment] = await Promise.all([
      razorpayGet(`orders/${encodeURIComponent(orderId)}`, keyId, keySecret),
      razorpayGet(`payments/${encodeURIComponent(paymentId)}`, keyId, keySecret)
    ]);
    if (order.id !== orderId || order.amount !== intent.amount || order.currency !== intent.currency ||
        order.notes?.product !== PRODUCT || order.notes?.user_id !== user.id ||
        String(order.notes?.investigation_id || '') !== String(intent.investigation_id || '')) {
      return send(res, 400, { ok: false, error: 'ORDER_DETAILS_MISMATCH' });
    }
    if (payment.id !== paymentId || payment.order_id !== orderId || payment.amount !== intent.amount ||
        payment.currency !== intent.currency || payment.status !== 'captured') {
      return send(res, 400, { ok: false, error: 'PAYMENT_NOT_CAPTURED_OR_DETAILS_MISMATCH' });
    }
    if (intent.status === 'paid') {
      if (intent.razorpay_payment_id !== paymentId) return send(res, 409, { ok: false, error: 'ORDER_ALREADY_REDEEMED' });
      if (intent.investigation_id) {
        await supabaseRequest(
          `advanced_investigations?id=eq.${encodeURIComponent(intent.investigation_id)}&user_id=eq.${encodeURIComponent(user.id)}&status=not.in.(completed,superseded)`,
          'PATCH', serviceKey,
          { status: 'payment_verified', payment_status: 'paid', payment_verified_at: new Date().toISOString() }
        );
      }
      return send(res, 200, { ok: true, verified: true, product: PRODUCT, investigation_id: intent.investigation_id, payment_id: paymentId });
    }
    if (intent.status !== 'created') return send(res, 409, { ok: false, error: 'PAYMENT_ORDER_NOT_ACTIVE' });

    const updated = await supabaseRequest(
      `advanced_payment_intents?id=eq.${encodeURIComponent(intent.id)}&user_id=eq.${encodeURIComponent(user.id)}&status=eq.created`,
      'PATCH', serviceKey,
      { status: 'paid', razorpay_payment_id: paymentId, paid_at: new Date().toISOString() }
    );
    if (!Array.isArray(updated) || updated.length !== 1) {
      const check = await supabaseRequest(
        `advanced_payment_intents?id=eq.${encodeURIComponent(intent.id)}&user_id=eq.${encodeURIComponent(user.id)}&select=status,razorpay_payment_id&limit=1`,
        'GET', serviceKey, undefined, 'return=representation'
      );
      if (!check?.[0] || check[0].status !== 'paid' || check[0].razorpay_payment_id !== paymentId) {
        return send(res, 409, { ok: false, error: 'PAYMENT_ALREADY_PROCESSED_OR_CONFLICT' });
      }
    }
    if (!intent.investigation_id) return send(res, 409, { ok: false, error: 'INVESTIGATION_BINDING_MISSING' });
    await supabaseRequest(
      `advanced_investigations?id=eq.${encodeURIComponent(intent.investigation_id)}&user_id=eq.${encodeURIComponent(user.id)}`,
      'PATCH', serviceKey,
      { status: 'payment_verified', payment_status: 'paid', payment_verified_at: new Date().toISOString() }
    );
    return send(res, 200, { ok: true, verified: true, product: PRODUCT, investigation_id: intent.investigation_id, payment_id: paymentId });
  } catch (error) {
    console.error('ADVANCED_VERIFY_ERROR', error?.message || 'unknown');
    return send(res, 500, { ok: false, error: 'ADVANCED_PAYMENT_VERIFICATION_UNAVAILABLE' });
  }
}
