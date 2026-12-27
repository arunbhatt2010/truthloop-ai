import crypto from 'node:crypto';
import { inflateRawSync, inflateSync } from 'node:zlib';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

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
async function adminRest(path, method, serviceKey, body, prefer = 'return=representation') {
  const base = requiredEnv('SUPABASE_URL').replace(/\/$/, '');
  const response = await fetch(`${base}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      Prefer: prefer
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const data = await response.json().catch(() => []);
  if (!response.ok) throw new Error('SUPABASE_ADVANCED_RECORD_ERROR');
  return data;
}

function decodeXml(value = '') {
  return String(value).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}
function decodePdfLiteral(value) {
  const inner = value.slice(1, -1);
  return inner.replace(/\\([nrtbf()\\])/g, (_, ch) => ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' }[ch] || ch))
    .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8))).replace(/\\\r?\n/g, '');
}
function extractPdfText(buffer) {
  const source = buffer.toString('latin1');
  const segments = [];
  let totalBytes = 0;
  const streamRegex = /(<<[\s\S]*?>>)\s*stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match;
  while ((match = streamRegex.exec(source)) !== null) {
    const dict = match[1];
    let bytes = Buffer.from(match[2], 'latin1');
    if (/\/FlateDecode/.test(dict)) {
      try { bytes = inflateSync(bytes, { maxOutputLength: 4 * 1024 * 1024 }); }
      catch { try { bytes = inflateRawSync(bytes, { maxOutputLength: 4 * 1024 * 1024 }); } catch { continue; } }
    } else if (/\/Filter/.test(dict)) continue;
    totalBytes += bytes.length;
    if (totalBytes > 30 * 1024 * 1024) throw new Error('PDF_DECOMPRESSED_CONTENT_LIMIT_EXCEEDED');
    segments.push(bytes.toString('latin1'));
  }
  const content = segments.join('\n') + '\n' + source;
  const text = [];
  const textOps = /\((?:\\.|[^\\)])*\)\s*Tj|\[(.*?)\]\s*TJ|<([0-9a-f\s]+)>\s*Tj/gs;
  let op;
  while ((op = textOps.exec(content)) !== null) {
    if (op[1] !== undefined) {
      for (const part of op[1].matchAll(/\((?:\\.|[^\\)])*\)/g)) text.push(decodePdfLiteral(part[0]));
    } else if (op[2] !== undefined) {
      const hex = op[2].replace(/\s/g, '');
      try {
        const raw = Buffer.from(hex.length % 2 ? `${hex}0` : hex, 'hex');
        if (raw.length > 1 && raw[0] === 0) {
          const swapped = Buffer.from(raw);
          if (swapped.length % 2 === 0) swapped.swap16();
          text.push(swapped.toString('utf16le'));
        } else text.push(raw.toString('latin1'));
      } catch {}
    } else text.push(decodePdfLiteral(op[0].slice(0, op[0].lastIndexOf(')') + 1)));
  }
  return text.join(' ').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, ' ').replace(/\s+/g, ' ').trim();
}
function extractPptxSlides(buffer) {
  const eocd = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  let eocdIndex = -1;
  for (let i = Math.max(0, buffer.length - 65557); i <= buffer.length - 22; i++) if (buffer.subarray(i, i + 4).equals(eocd)) eocdIndex = i;
  if (eocdIndex < 0) throw new Error('PPTX_ZIP_DIRECTORY_MISSING');
  const entries = buffer.readUInt16LE(eocdIndex + 10);
  let cursor = buffer.readUInt32LE(eocdIndex + 16);
  const slides = [];
  let totalXmlBytes = 0;
  for (let index = 0; index < entries && cursor + 46 <= buffer.length; index++) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    cursor += 46 + nameLength + extraLength + commentLength;
    const slideMatch = name.match(/^ppt\/slides\/slide(\d+)\.xml$/);
    if (!slideMatch || localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) continue;
    const dataStart = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    let xml;
    if (method === 0) xml = compressed.toString('utf8');
    else if (method === 8) xml = inflateRawSync(compressed, { maxOutputLength: 2 * 1024 * 1024 }).toString('utf8');
    else continue;
    totalXmlBytes += Buffer.byteLength(xml, 'utf8');
    if (totalXmlBytes > 30 * 1024 * 1024) throw new Error('PPTX_DECOMPRESSED_CONTENT_LIMIT_EXCEEDED');
    const text = [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map(item => decodeXml(item[1])).join(' ').replace(/\s+/g, ' ').trim();
    slides.push({ slide_number: Number(slideMatch[1]), text });
    if (slides.length > 300) throw new Error('PPTX_SLIDE_COUNT_LIMIT_EXCEEDED');
  }
  return slides.filter(slide => slide.text);
}
function validateDeckContent(buffer, filename, mimeType) {
  const extension = String(filename || '').toLowerCase().split('.').pop();
  if (extension === 'pdf' && mimeType === 'application/pdf' && buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    if (extractPdfText(buffer).length < 120) throw new Error('PDF_TEXT_EXTRACTION_INSUFFICIENT');
    return;
  }
  if (extension === 'pptx' && mimeType === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' && buffer[0] === 0x50 && buffer[1] === 0x4b) {
    const slides = extractPptxSlides(buffer);
    if (!slides.length || slides.reduce((sum, slide) => sum + slide.text.length, 0) < 120) throw new Error('PPTX_TEXT_EXTRACTION_INSUFFICIENT');
    return;
  }
  throw new Error('PITCH_DECK_CONTENT_OR_TYPE_INVALID');
}

function isPublicAddress(address) {
  const value = String(address || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (value.startsWith('::ffff:')) return isPublicAddress(value.slice(7));
  if (isIP(value) === 4) {
    const parts = value.split('.').map(Number);
    const [a, b, c] = parts;
    if (parts.length !== 4 || parts.some(n => n < 0 || n > 255)) return false;
    if (a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) ||
        (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
        (a === 203 && b === 0 && c === 113) || a === 255) return false;
    return true;
  }
  if (isIP(value) === 6) {
    if (value === '::' || value === '::1' || /^f[cd]/i.test(value) || /^fe[89ab]/i.test(value) ||
        value.startsWith('ff') || value.startsWith('2001:db8:') || value.startsWith('::ffff:')) return false;
    return true;
  }
  return false;
}
async function validatePublicHttpsWebsite(value) {
  let url;
  try { url = new URL(String(value || '').trim()); } catch { return false; }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || !hostname ||
      hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') ||
      hostname.endsWith('.internal') || hostname.endsWith('.lan')) return false;
  if (isIP(hostname)) return isPublicAddress(hostname);
  try {
    const records = await dnsLookup(hostname, { all: true, verbatim: true });
    return Array.isArray(records) && records.length > 0 && records.every(record => isPublicAddress(record.address));
  } catch {
    return false;
  }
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
    const investigationId = typeof body.investigation_id === 'string' ? body.investigation_id : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(investigationId)) {
      return send(res, 400, { ok: false, error: 'VALID_INVESTIGATION_REQUIRED' });
    }

    const serviceKey = requiredEnv('SUPABASE_SERVICE_ROLE_KEY');
    const investigationRows = await adminRest(
      `advanced_investigations?select=id,user_id,website_url,deck_object_path,original_filename,mime_type,file_size_bytes,upload_status,status,payment_status&id=eq.${encodeURIComponent(investigationId)}&user_id=eq.${encodeURIComponent(user.id)}&limit=1`,
      'GET', serviceKey
    );
    const investigation = Array.isArray(investigationRows) ? investigationRows[0] : null;
    if (!investigation) return send(res, 404, { ok: false, error: 'INVESTIGATION_NOT_FOUND_FOR_ACCOUNT' });
    if (investigation.upload_status !== 'validated' || investigation.status !== 'ready_for_payment' || !investigation.deck_object_path) {
      return send(res, 409, { ok: false, error: 'PITCH_DECK_NOT_VALIDATED' });
    }
    if (!String(investigation.deck_object_path).startsWith(`${user.id}/${investigationId}/`)) {
      return send(res, 400, { ok: false, error: 'INVALID_PRIVATE_DECK_PATH' });
    }
    const deckMime = String(investigation.mime_type || '');
    const deckName = String(investigation.original_filename || '').toLowerCase();
    const deckSize = Number(investigation.file_size_bytes || 0);
    if (!((deckName.endsWith('.pdf') && deckMime === 'application/pdf') ||
          (deckName.endsWith('.pptx') && deckMime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation')) ||
        deckSize < 16 || deckSize > 12 * 1024 * 1024) {
      return send(res, 400, { ok: false, error: 'PITCH_DECK_METADATA_INVALID' });
    }
    const encodedDeckPath = investigation.deck_object_path.split('/').map(encodeURIComponent).join('/');
    const deckCheck = await fetch(`${requiredEnv('SUPABASE_URL').replace(/\/$/, '')}/storage/v1/object/authenticated/truthloop-advanced-private/${encodedDeckPath}`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` }
    });
    if (!deckCheck.ok) return send(res, 409, { ok: false, error: 'PRIVATE_PITCH_DECK_NOT_FOUND' });
    const signatureBytes = Buffer.from(await deckCheck.arrayBuffer());
    const isPdfSignature = signatureBytes.subarray(0, 5).toString('ascii') === '%PDF-';
    const isZipSignature = signatureBytes[0] === 0x50 && signatureBytes[1] === 0x4b;
    if ((deckMime === 'application/pdf' && !isPdfSignature) || (deckMime !== 'application/pdf' && !isZipSignature)) {
      return send(res, 400, { ok: false, error: 'PITCH_DECK_SIGNATURE_INVALID' });
    }
    if (signatureBytes.length !== deckSize) return send(res, 400, { ok: false, error: 'PITCH_DECK_SIZE_MISMATCH' });
    try { validateDeckContent(signatureBytes, deckName, deckMime); }
    catch (validationError) {
      console.warn('ADVANCED_DECK_CONTENT_VALIDATION_FAILED', validationError?.message || 'unknown');
      return send(res, 400, { ok: false, error: 'PITCH_DECK_CONTENT_VALIDATION_FAILED', reason: validationError?.message || 'Deck content could not be validated.' });
    }
    if (investigation.payment_status === 'paid') return send(res, 409, { ok: false, error: 'INVESTIGATION_ALREADY_PAID' });
    if (!(await validatePublicHttpsWebsite(investigation.website_url))) {
      return send(res, 400, { ok: false, error: 'INVALID_PUBLIC_COMPANY_WEBSITE_URL' });
    }

    const keyId = requiredEnv('RAZORPAY_KEY_ID');
    const keySecret = requiredEnv('RAZORPAY_KEY_SECRET');

    // Reuse an existing active order for this investigation. This prevents a
    // checkout dismissal/network retry from creating a second chargeable order.
    const activeOrders = await adminRest(
      `advanced_payment_intents?select=id,razorpay_order_id,amount,currency,product,status&user_id=eq.${encodeURIComponent(user.id)}&investigation_id=eq.${encodeURIComponent(investigationId)}&status=eq.created&limit=1`,
      'GET', serviceKey
    );
    const activeIntent = Array.isArray(activeOrders) ? activeOrders[0] : null;
    if (activeIntent) {
      if (activeIntent.product !== PRODUCT || activeIntent.amount !== amount || activeIntent.currency !== currency) {
        return send(res, 409, { ok: false, error: 'EXISTING_ORDER_CURRENCY_OR_AMOUNT_MISMATCH' });
      }
      const existingResponse = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(activeIntent.razorpay_order_id)}`, {
        headers: { Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}` }
      });
      const existingOrder = await existingResponse.json().catch(() => ({}));
      if (!existingResponse.ok || existingOrder.id !== activeIntent.razorpay_order_id ||
          existingOrder.amount !== amount || existingOrder.currency !== currency ||
          existingOrder.notes?.product !== PRODUCT || existingOrder.notes?.user_id !== user.id ||
          existingOrder.notes?.investigation_id !== investigationId) {
        return send(res, 409, { ok: false, error: 'EXISTING_ORDER_NOT_REUSABLE' });
      }
      if (existingOrder.status === 'paid') {
        // Recover a captured payment if the browser lost the Razorpay callback.
        const paymentsResponse = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(existingOrder.id)}/payments`, {
          headers: { Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}` }
        });
        const paymentsPayload = await paymentsResponse.json().catch(() => ({}));
        const captured = Array.isArray(paymentsPayload.items) ? paymentsPayload.items.find(payment =>
          payment.order_id === existingOrder.id && payment.status === 'captured' &&
          payment.amount === amount && payment.currency === currency
        ) : null;
        if (!paymentsResponse.ok || !captured?.id) return send(res, 409, { ok: false, error: 'PAID_ORDER_PAYMENT_NOT_FOUND' });
        await adminRest(
          `advanced_payment_intents?id=eq.${encodeURIComponent(activeIntent.id)}&status=eq.created`,
          'PATCH', serviceKey,
          { status: 'paid', razorpay_payment_id: captured.id, paid_at: new Date().toISOString() }
        );
        await adminRest(
          `advanced_investigations?id=eq.${encodeURIComponent(investigationId)}&user_id=eq.${encodeURIComponent(user.id)}`,
          'PATCH', serviceKey,
          { status: 'payment_verified', payment_status: 'paid', payment_verified_at: new Date().toISOString() }
        );
        return send(res, 200, { ok: true, already_paid: true, verified: true, product: PRODUCT, investigation_id: investigationId, payment_id: captured.id });
      }
      return send(res, 200, {
        ok: true, order_id: existingOrder.id, amount, currency, key_id: keyId,
        product: PRODUCT, investigation_id: investigationId, reused: true
      });
    }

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
    await adminRest(
      `advanced_investigations?id=eq.${encodeURIComponent(investigationId)}&user_id=eq.${encodeURIComponent(user.id)}`,
      'PATCH', serviceKey,
      { status: 'ready_for_payment', payment_status: 'created' }
    );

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
