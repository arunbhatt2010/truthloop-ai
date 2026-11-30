// Consolidated TruthLoop Security Brain + protected endpoints.
// Single new Vercel API file to keep the deployment footprint minimal.
// All actions share the same server-side Redis/session/report/payment primitives.
import { createHash, randomBytes, createHmac, timingSafeEqual } from "node:crypto";

const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 24 * 180;
const DEFAULT_ENTITLEMENT_TTL_SECONDS = 60 * 60 * 24 * 180;

let redisInitAttempted = false;
let redisClientPromise;

export function isRedisConfigured(env = process.env) {
  return Boolean(
    String(env.UPSTASH_REDIS_REST_URL || "").trim() &&
    String(env.UPSTASH_REDIS_REST_TOKEN || "").trim()
  );
}

export function hashSecurityIdentifier(value) {
  return createHash("sha256")
    .update(String(value || ""), "utf8")
    .digest("hex");
}

export function createOpaqueSessionToken() {
  return randomBytes(32).toString("base64url");
}

export function normalizeSecurityIdentifier(value, maxLength = 180) {
  const normalized = String(value || "").trim();
  if (!normalized || normalized.length > maxLength) return null;
  if (!/^[A-Za-z0-9._:-]+$/.test(normalized)) return null;
  return normalized;
}

export async function getSecurityRedis(env = process.env) {
  if (!isRedisConfigured(env)) return null;
  if (!redisClientPromise && !redisInitAttempted) {
    redisInitAttempted = true;
    redisClientPromise = import("@upstash/redis")
      .then(({ Redis }) => new Redis({
        url: env.UPSTASH_REDIS_REST_URL,
        token: env.UPSTASH_REDIS_REST_TOKEN,
        retry: { retries: 0 }
      }))
      .catch(() => null);
  }
  return redisClientPromise || null;
}

function sessionKey(token) {
  return `tl:sec:session:${hashSecurityIdentifier(token)}`;
}

function entitlementKey(token, reportId) {
  return `tl:sec:entitlement:${hashSecurityIdentifier(token)}:${hashSecurityIdentifier(reportId)}`;
}

function rateKey(identifier) {
  return `tl:sec:rate:${hashSecurityIdentifier(identifier)}`;
}

/**
 * Store only a hash-derived key for the opaque browser session token.
 * The raw token must never be logged or persisted in browser-readable storage
 * by this module. Redis failures are reported to the caller; they are not
 * silently converted into an authenticated session.
 */
export async function saveAnonymousSession({ token, metadata = {}, ttlSeconds = DEFAULT_SESSION_TTL_SECONDS, redis } = {}) {
  redis = redis === undefined ? await getSecurityRedis() : redis;
  if (!redis || !token || typeof token !== "string") {
    return { ok: false, reason: "security_store_unavailable" };
  }
  try {
    const value = {
      createdAt: new Date().toISOString(),
      metadata: metadata && typeof metadata === "object" ? metadata : {}
    };
    await redis.set(sessionKey(token), JSON.stringify(value), { ex: Math.max(60, Number(ttlSeconds) || DEFAULT_SESSION_TTL_SECONDS) });
    return { ok: true };
  } catch (_) {
    return { ok: false, reason: "security_store_unavailable" };
  }
}

export async function validateAnonymousSession({ token, redis } = {}) {
  redis = redis === undefined ? await getSecurityRedis() : redis;
  if (!redis || !token || typeof token !== "string") return false;
  try {
    return Boolean(await redis.get(sessionKey(token)));
  } catch (_) {
    return false;
  }
}

/**
 * Entitlements are fail-closed: if Redis cannot persist or read the grant,
 * the report must remain locked. Call only after authoritative Razorpay
 * signature + order + captured-payment verification has succeeded.
 */
export async function grantReportEntitlementForSessionHash({ sessionHash, reportId, orderId, paymentId, amount, currency, ttlSeconds = DEFAULT_ENTITLEMENT_TTL_SECONDS, redis } = {}) {
  redis = redis === undefined ? await getSecurityRedis() : redis;
  const safeSessionHash = String(sessionHash || "").trim().toLowerCase();
  const safeReportId = normalizeSecurityIdentifier(reportId, 180);
  const safeOrderId = normalizeSecurityIdentifier(orderId, 120);
  const safePaymentId = normalizeSecurityIdentifier(paymentId, 120);
  const safeCurrency = String(currency || "").toUpperCase();
  const expectedAmount = safeCurrency === "INR" ? 49900 : safeCurrency === "USD" ? 999 : null;
  if (!redis || !/^[a-f0-9]{64}$/.test(safeSessionHash) || !safeReportId || !safeOrderId || !safePaymentId || Number(amount) !== expectedAmount) {
    return { ok: false, reason: "entitlement_store_unavailable_or_invalid" };
  }
  try {
    const record = {
      status: "paid",
      provider: "razorpay",
      orderId: safeOrderId,
      paymentId: safePaymentId,
      amount: Number(amount),
      currency: safeCurrency,
      grantedAt: new Date().toISOString()
    };
    const key = `tl:sec:entitlement:${safeSessionHash}:${hashSecurityIdentifier(safeReportId)}`;
    await redis.set(key, JSON.stringify(record), { ex: Math.max(60, Number(ttlSeconds) || DEFAULT_ENTITLEMENT_TTL_SECONDS) });
    return { ok: true };
  } catch (_) {
    return { ok: false, reason: "entitlement_store_unavailable" };
  }
}

export async function grantReportEntitlement(options = {}) {
  if (!options.token || typeof options.token !== "string") return { ok: false, reason: "entitlement_store_unavailable_or_invalid" };
  return grantReportEntitlementForSessionHash({ ...options, sessionHash: hashSecurityIdentifier(options.token) });
}

export async function hasReportEntitlement({ token, reportId, redis } = {}) {
  redis = redis === undefined ? await getSecurityRedis() : redis;
  const safeReportId = normalizeSecurityIdentifier(reportId, 180);
  if (!redis || !token || !safeReportId) return false;
  try {
    const raw = await redis.get(entitlementKey(token, safeReportId));
    if (!raw) return false;
    const record = typeof raw === "string" ? JSON.parse(raw) : raw;
    const expectedAmount = record?.currency === "INR" ? 49900 : record?.currency === "USD" ? 999 : null;
    return Boolean(record && record.status === "paid" && record.provider === "razorpay" &&
      record.paymentId && record.orderId && Number(record.amount) === expectedAmount);
  } catch (_) {
    return false;
  }
}

/**
 * Best-effort fixed-window abuse counter. Redis outages deliberately fail open
 * here so investigation generation is not interrupted. Payment entitlement
 * checks above remain fail-closed and must never use this fallback.
 */
export async function checkRateLimit({ identifier, limit = 30, windowSeconds = 60, redis } = {}) {
  redis = redis === undefined ? await getSecurityRedis() : redis;
  if (!redis || !identifier) return { allowed: true, degraded: true, count: null };
  const key = rateKey(identifier);
  try {
    const count = Number(await redis.incr(key));
    if (count === 1) await redis.expire(key, Math.max(1, Number(windowSeconds) || 60));
    return { allowed: count <= Math.max(1, Number(limit) || 30), degraded: false, count };
  } catch (_) {
    return { allowed: true, degraded: true, count: null };
  }
}

export function securityCachePolicyHeaders(res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
}

const DEFAULT_REPORT_TTL_SECONDS = 60 * 60 * 24 * 180;
const DEFAULT_ORDER_BINDING_TTL_SECONDS = 60 * 60 * 24 * 2;

export function readCookie(req, name) {
  const header = String(req?.headers?.cookie || "");
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (key !== name) continue;
    try { return decodeURIComponent(part.slice(index + 1).trim()); }
    catch (_) { return null; }
  }
  return null;
}

export function getAnonymousSessionToken(req) {
  const token = readCookie(req, "tl_session");
  return typeof token === "string" && /^[A-Za-z0-9_-]{40,100}$/.test(token) ? token : null;
}

function protectedReportKey(token, reportId) {
  return `tl:sec:report:${hashSecurityIdentifier(token)}:${hashSecurityIdentifier(reportId)}`;
}

function paymentOrderKey(orderId) {
  return `tl:sec:razorpay-order:${hashSecurityIdentifier(orderId)}`;
}

function normalizeSourceRegistry(registry) {
  if (!Array.isArray(registry)) return [];
  return registry.map(item => {
    // Preserve the source identifier exactly as issued by the evidence pipeline.
    // The display layer may normalize a citation for matching, but storage must
    // never renumber or rewrite the canonical ID.
    const sourceId = String(item?.sourceId || item?.id || "").trim().slice(0, 120);
    if (!sourceId) return null;
    const rawUrl = String(item?.url || "").trim();
    let url = "";
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") url = parsed.toString();
    } catch (_) {}
    return {
      sourceId,
      sourceType: String(item?.sourceType || "public_evidence").slice(0, 120),
      title: String(item?.title || "Untitled source").slice(0, 500),
      url,
      date: item?.date ? String(item.date).slice(0, 80) : null,
      publishedDate: item?.publishedDate ? String(item.publishedDate).slice(0, 80) : null,
      collectedAt: item?.collectedAt ? String(item.collectedAt).slice(0, 80) : null,
      evidenceStream: item?.evidenceStream ? String(item.evidenceStream).slice(0, 120) : null,
      pageCategory: item?.pageCategory ? String(item.pageCategory).slice(0, 120) : null
    };
  }).filter(Boolean);
}

function canonicalCitationId(value) {
  const match = String(value || "").trim().match(/^SOURCE_(\d{1,3})$/i);
  return match ? `SOURCE_${match[1].padStart(2, "0")}` : "";
}

function normalizeHeadingLine(line) {
  return String(line || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/^\s*(?:#{1,6}\s*)?/, "")
    .replace(/[>*_`~]/g, "")
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/^\s*(?:section|part)\s*/i, "")
    .replace(/^\s*(?:0?[1-8])\s*(?:[.)\-:|–—]\s*|\s+)/i, "")
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .toLowerCase()
    .trim();
}

const REPORT_SECTION_TITLES = [
  "01. Identity & Self-Representation",
  "02. Claims, Commitments & Intentions",
  "03. Actions & Demonstrated Track Record",
  "04. Capability & Execution Evidence",
  "05. Independent Validation & Relationships",
  "06. Consistency & Evolution Over Time",
  "07. Reliability, Accountability & Risk Signals",
  "08. Overall Pattern & Future Readiness"
];

function parseReportSections(reportText) {
  const lines = String(reportText || "").replace(/\r/g, "").split("\n");
  const normalizedTitles = REPORT_SECTION_TITLES.map(normalizeHeadingLine);
  const matches = [];
  lines.forEach((line, lineIndex) => {
    const normalizedLine = normalizeHeadingLine(line);
    if (!normalizedLine) return;
    const sectionIndex = normalizedTitles.findIndex(title => normalizedLine === title || normalizedLine.startsWith(title + " "));
    if (sectionIndex >= 0) matches.push({ sectionIndex, lineIndex });
  });
  const bodies = REPORT_SECTION_TITLES.map(() => "");
  matches.forEach((match, index) => {
    const nextLine = index + 1 < matches.length ? matches[index + 1].lineIndex : lines.length;
    const body = lines.slice(match.lineIndex + 1, nextLine).join("\n").trim();
    if (body) bodies[match.sectionIndex] = [bodies[match.sectionIndex], body].filter(Boolean).join("\n\n");
  });
  return { bodies, hasRecognizedHeadings: matches.length > 0 };
}

function selectFreeFinding(reportText) {
  const parsed = parseReportSections(reportText);
  const candidateIndexes = [0, 1, 2, 3, 4, 5, 6];
  const clean = value => String(value || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  const count = (text, regex) => (text.match(regex) || []).length;
  const scoreFinding = (body, sectionIndex) => {
    const text = clean(body);
    if (text.length < 160) return null;
    const sourceRefs = new Set((text.match(/\bSOURCE_\d{1,3}\b/gi) || []).map(x => x.toUpperCase()));
    const hasEvidenceAnchor = sourceRefs.size > 0 || /https?:\/\/|dated evidence|public record|source reference/i.test(text);
    if (!hasEvidenceAnchor) return null;
    const adverseText = text
      .replace(/\b(?:no|not any|without)\s+(?:(?:material|confirmed|clear|direct)\s+)?(?:contradictions?|inconsistencies?|discrepancies|conflicts?)\b/gi, " ")
      .replace(/\b(?:did not|does not|do not|could not)\s+(?:identify|find|establish|detect)\s+(?:any\s+)?(?:material\s+)?(?:contradictions?|inconsistencies?|discrepancies|conflicts?)\b/gi, " ");
    let score = 0;
    score += Math.min(30, count(adverseText, /\bconfirmed contradiction\b|\bmaterial(?:ly)? conflict(?:s|ed|ing)?\b|\bcontradict(?:s|ed|ory|ion)\b|\bdiscrepanc(?:y|ies)\b/gi) * 12);
    score += Math.min(18, count(adverseText, /\bpotential inconsisten(?:cy|cies)\b|\bunresolved difference\b|\bmaterial gap\b|\bdoes not match\b|\bdoes not align\b|\bdiverg(?:e|es|ed|ence)\b/gi) * 7);
    score += Math.min(15, count(adverseText, /\bmissed commitment\b|\bmissed deadline\b|\breversed\b|\bwithdrawn\b|\bfailed to deliver\b|\bdelayed\b|\bcomplaint\b|\bdispute\b|\bregulatory action\b|\bsecurity incident\b|\bunresolved issue\b/gi) * 5);
    score += Math.min(12, count(adverseText, /\bnot independently verified\b|\binsufficient evidence\b|\bnot found in collected\b|\bno independent record\b|\bnot substantiated\b|\bnot demonstrated\b|\bunknown\b/gi) * 3);
    score += Math.min(10, count(text, /\b(?:independently corroborated|independently verified|measured|audited|documented outcome|paid usage|retention rate|revenue|gross margin|repeat purchase|customer adoption)\b/gi) * 2);
    score += Math.min(4, sourceRefs.size);
    if (sectionIndex === 6 && score === 0) return null;
    return { score, textLength: text.length, sourceCount: sourceRefs.size };
  };
  const ranked = candidateIndexes.map(index => {
    const body = parsed.bodies[index] || "";
    const quality = scoreFinding(body, index);
    return quality ? { index, title: REPORT_SECTION_TITLES[index], body, ...quality } : null;
  }).filter(Boolean).sort((a, b) => b.score - a.score || b.sourceCount - a.sourceCount || b.textLength - a.textLength || a.index - b.index);
  if (ranked.length) return { ...ranked[0], fallback: false };
  const fallbackCandidates = candidateIndexes.map(index => {
    const body = parsed.bodies[index] || "";
    const text = clean(body);
    if (text.length < 100) return null;
    const sourceCount = new Set((text.match(/\bSOURCE_\d{1,3}\b/gi) || []).map(x => x.toUpperCase())).size;
    return sourceCount ? { index, title: REPORT_SECTION_TITLES[index], body, textLength: text.length, sourceCount } : null;
  }).filter(Boolean).sort((a, b) => b.sourceCount - a.sourceCount || b.textLength - a.textLength || a.index - b.index);
  return fallbackCandidates.length ? { ...fallbackCandidates[0], fallback: true } : null;
}

export function buildFreeFindingPreview(reportText, evidenceRegistry) {
  const selected = selectFreeFinding(reportText);
  if (!selected) return null;
  const registry = normalizeSourceRegistry(evidenceRegistry);
  const referencedIds = [...new Set((String(selected.body).match(/\bSOURCE_\d{1,3}\b/gi) || []).map(canonicalCitationId).filter(Boolean))];
  const sources = referencedIds.map(id => registry.find(source => canonicalCitationId(source.sourceId) === id)).filter(source => source && source.url);
  // A Free Finding is not ready for paywall display unless every citation it
  // contains resolves to a real public URL in the canonical registry.
  if (!referencedIds.length || sources.length !== referencedIds.length) return null;
  return {
    sectionIndex: selected.index,
    title: selected.title,
    body: String(selected.body),
    sources,
    fallback: selected.fallback === true,
    evidenceRegistryCount: registry.length
  };
}

export async function storeProtectedReport({ token, reportId, report, evidenceRegistry, metadata = {}, ttlSeconds = DEFAULT_REPORT_TTL_SECONDS, redis } = {}) {
  redis = redis === undefined ? await getSecurityRedis() : redis;
  const safeReportId = normalizeSecurityIdentifier(reportId || `rpt_${randomBytes(18).toString("hex")}`, 180);
  const reportText = typeof report === "string" ? report : "";
  if (!redis || !token || !safeReportId || !reportText.trim()) return { ok: false, reason: "report_store_unavailable_or_invalid" };
  if (!Array.isArray(evidenceRegistry)) return { ok: false, reason: "evidence_registry_missing" };
  if (evidenceRegistry.length > 2000) return { ok: false, reason: "evidence_registry_exceeds_storage_limit" };

  let canonicalRegistry;
  let preview;
  let serialized;
  try {
    // Keep the evidence registry as generated by the internal evidence pipeline.
    // The paid response and download must receive the exact same IDs and fields;
    // normalization is used only to create the small pre-payment preview.
    canonicalRegistry = JSON.parse(JSON.stringify(evidenceRegistry));
    preview = buildFreeFindingPreview(reportText, canonicalRegistry);
    if (!preview) return { ok: false, reason: "free_finding_preview_unavailable" };
    const record = {
      reportId: safeReportId,
      sessionHash: hashSecurityIdentifier(token),
      report: reportText,
      evidenceRegistry: canonicalRegistry,
      metadata: metadata && typeof metadata === "object" ? metadata : {},
      createdAt: new Date().toISOString()
    };
    serialized = JSON.stringify(record);
  } catch (_) {
    return { ok: false, reason: "report_or_registry_not_serializable" };
  }
  if (Buffer.byteLength(serialized, "utf8") > 4 * 1024 * 1024) return { ok: false, reason: "report_exceeds_storage_limit" };
  try {
    await redis.set(protectedReportKey(token, safeReportId), serialized, { ex: Math.max(3600, Number(ttlSeconds) || DEFAULT_REPORT_TTL_SECONDS) });
    return { ok: true, reportId: safeReportId, preview, evidenceRegistryCount: canonicalRegistry.length };
  } catch (_) {
    return { ok: false, reason: "report_store_unavailable" };
  }
}

export async function loadProtectedReport({ token, reportId, redis } = {}) {
  redis = redis === undefined ? await getSecurityRedis() : redis;
  const safeReportId = normalizeSecurityIdentifier(reportId, 180);
  if (!redis || !token || !safeReportId) return null;
  try {
    const raw = await redis.get(protectedReportKey(token, safeReportId));
    if (!raw) return null;
    const record = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!record || record.reportId !== safeReportId || record.sessionHash !== hashSecurityIdentifier(token) || typeof record.report !== "string" || !record.report.trim()) return null;
    return record;
  } catch (_) {
    return null;
  }
}

export async function savePaymentOrderBinding({ token, orderId, reportId, amount, currency, ttlSeconds = DEFAULT_ORDER_BINDING_TTL_SECONDS, redis } = {}) {
  redis = redis === undefined ? await getSecurityRedis() : redis;
  const safeOrderId = normalizeSecurityIdentifier(orderId, 120);
  const safeReportId = normalizeSecurityIdentifier(reportId, 180);
  const safeCurrency = String(currency || "").toUpperCase();
  const expectedAmount = safeCurrency === "INR" ? 49900 : safeCurrency === "USD" ? 999 : null;
  if (!redis || !token || !safeOrderId || !safeReportId || Number(amount) !== expectedAmount) return { ok: false };
  try {
    const record = {
      orderId: safeOrderId,
      reportId: safeReportId,
      sessionHash: hashSecurityIdentifier(token),
      amount: Number(amount),
      currency: safeCurrency,
      createdAt: new Date().toISOString()
    };
    await redis.set(paymentOrderKey(safeOrderId), JSON.stringify(record), { ex: Math.max(600, Number(ttlSeconds) || DEFAULT_ORDER_BINDING_TTL_SECONDS) });
    return { ok: true };
  } catch (_) {
    return { ok: false };
  }
}


export async function loadProtectedReportBySessionHash({ sessionHash, reportId, redis } = {}) {
  redis = redis === undefined ? await getSecurityRedis() : redis;
  const safeSessionHash = String(sessionHash || "").trim().toLowerCase();
  const safeReportId = normalizeSecurityIdentifier(reportId, 180);
  if (!redis || !/^[a-f0-9]{64}$/.test(safeSessionHash) || !safeReportId) return null;
  try {
    const key = `tl:sec:report:${safeSessionHash}:${hashSecurityIdentifier(safeReportId)}`;
    const raw = await redis.get(key);
    if (!raw) return null;
    const record = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!record || record.reportId !== safeReportId || record.sessionHash !== safeSessionHash || typeof record.report !== "string" || !record.report.trim()) return null;
    return record;
  } catch (_) {
    return null;
  }
}

export async function loadPaymentOrderBindingByOrderId({ orderId, redis } = {}) {
  redis = redis === undefined ? await getSecurityRedis() : redis;
  const safeOrderId = normalizeSecurityIdentifier(orderId, 120);
  if (!redis || !safeOrderId) return null;
  try {
    const raw = await redis.get(paymentOrderKey(safeOrderId));
    if (!raw) return null;
    const record = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!record || record.orderId !== safeOrderId || !/^[a-f0-9]{64}$/.test(String(record.sessionHash || ""))) return null;
    const expectedAmount = record.currency === "INR" ? 49900 : record.currency === "USD" ? 999 : null;
    if (!record.reportId || Number(record.amount) !== expectedAmount) return null;
    return record;
  } catch (_) {
    return null;
  }
}

export async function loadPaymentOrderBinding({ token, orderId, reportId, amount, currency, redis } = {}) {
  redis = redis === undefined ? await getSecurityRedis() : redis;
  const safeOrderId = normalizeSecurityIdentifier(orderId, 120);
  if (!redis || !token || !safeOrderId) return null;
  try {
    const raw = await redis.get(paymentOrderKey(safeOrderId));
    if (!raw) return null;
    const record = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!record || record.orderId !== safeOrderId || record.sessionHash !== hashSecurityIdentifier(token)) return null;
    if (reportId && record.reportId !== reportId) return null;
    if (amount !== undefined && Number(record.amount) !== Number(amount)) return null;
    if (currency && record.currency !== String(currency).toUpperCase()) return null;
    return record;
  } catch (_) {
    return null;
  }
}


// Vercel must preserve the raw body for Razorpay webhook HMAC verification.
// Session and report actions do not require automatic body parsing.
export const config = { api: { bodyParser: false } };

const ALLOWED_ORIGINS = new Set(["https://truthloop.in", "https://www.truthloop.in"]);
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 180;

function paymentRegion(req) {
  const countryCode = String(req.headers["x-vercel-ip-country"] || "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(countryCode)) return { countryCode: null, currency: null };
  return { countryCode, currency: countryCode === "IN" ? "INR" : "USD" };
}

async function handleSession(req, res) {
  securityCachePolicyHeaders(res);
  const origin = req.headers.origin;
  if (origin && !ALLOWED_ORIGINS.has(origin)) return res.status(403).json({ ok: false, error: "origin_not_allowed" });
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Credentials", "true");
  }
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "method_not_allowed" });

  let token = getAnonymousSessionToken(req);
  const region = paymentRegion(req);
  if (token && await validateAnonymousSession({ token })) {
    return res.status(200).json({ ok: true, session: "active", ...region });
  }

  token = createOpaqueSessionToken();
  const saved = await saveAnonymousSession({
    token,
    metadata: { createdBy: "same_origin_browser", userAgent: String(req.headers["user-agent"] || "").slice(0, 180) },
    ttlSeconds: SESSION_TTL_SECONDS
  });
  if (!saved.ok) return res.status(503).json({ ok: false, error: "security_session_unavailable", message: "Secure report storage is temporarily unavailable. Please try again." });

  const secure = process.env.NODE_ENV === "production" || String(req.headers["x-forwarded-proto"] || "").toLowerCase() === "https";
  const cookie = `tl_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}${secure ? "; Secure" : ""}`;
  res.setHeader("Set-Cookie", cookie);
  return res.status(200).json({ ok: true, session: "created", ...region });
}


// Uses shared ALLOWED_ORIGINS declared above.

async function handleReport(req, res) {
  securityCachePolicyHeaders(res);
  const origin = req.headers.origin;
  if (origin && !ALLOWED_ORIGINS.has(origin)) return res.status(403).json({ ok: false, error: "origin_not_allowed" });
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Credentials", "true");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") return res.status(405).json({ ok: false, error: "method_not_allowed" });

  const token = getAnonymousSessionToken(req);
  const reportId = String(req.query?.reportId || "").trim();
  if (!token || !await validateAnonymousSession({ token })) {
    return res.status(401).json({ ok: false, error: "session_required" });
  }
  const report = await loadProtectedReport({ token, reportId });
  if (!report) return res.status(404).json({ ok: false, error: "report_not_found" });
  if (!await hasReportEntitlement({ token, reportId })) {
    return res.status(402).json({ ok: false, paid: false, error: "payment_required" });
  }

  const registry = Array.isArray(report.evidenceRegistry) ? report.evidenceRegistry : [];
  return res.status(200).json({
    ok: true,
    reportId,
    reply: report.report,
    evidenceRegistry: registry,
    evidenceRegistryCount: registry.length
  });
}


const MAX_WEBHOOK_BYTES = 1024 * 1024;

async function readRawBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > MAX_WEBHOOK_BYTES) throw new Error("webhook_body_too_large");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, total);
}

function safeEqualHex(left, right) {
  if (!/^[a-f0-9]{64}$/i.test(String(left || "")) || !/^[a-f0-9]{64}$/i.test(String(right || ""))) return false;
  const a = Buffer.from(String(left), "hex");
  const b = Buffer.from(String(right), "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function verifyRazorpayWebhookSignature(rawBody, suppliedSignature, secret) {
  if (!secret || !Buffer.isBuffer(rawBody)) return false;
  const expected = createHmac("sha256", String(secret)).update(rawBody).digest("hex");
  return safeEqualHex(suppliedSignature, expected);
}

async function handleWebhook(req, res) {
  securityCachePolicyHeaders(res);
  if (req.method !== "POST") return res.status(405).json({ received: false, error: "method_not_allowed" });
  const secret = String(process.env.RAZORPAY_WEBHOOK_SECRET || "");
  if (!secret) return res.status(503).json({ received: false, error: "webhook_not_configured" });

  try {
    const rawBody = await readRawBody(req);
    const suppliedSignature = req.headers["x-razorpay-signature"];
    if (!verifyRazorpayWebhookSignature(rawBody, suppliedSignature, secret)) {
      return res.status(400).json({ received: false, error: "invalid_webhook_signature" });
    }

    let event;
    try { event = JSON.parse(rawBody.toString("utf8")); }
    catch (_) { return res.status(400).json({ received: false, error: "invalid_webhook_payload" }); }

    // Only captured payments can grant access. Authorized/failed/refunded and
    // unrelated events do not create or revoke a report entitlement here.
    if (event?.event !== "payment.captured") {
      return res.status(200).json({ received: true, ignored: true });
    }

    const payment = event?.payload?.payment?.entity;
    const orderId = String(payment?.order_id || "");
    const paymentId = String(payment?.id || "");
    const currency = String(payment?.currency || "").toUpperCase();
    const amount = Number(payment?.amount);
    if (!orderId || !paymentId || payment?.status !== "captured" || payment?.captured !== true) {
      return res.status(400).json({ received: false, error: "captured_payment_fields_missing" });
    }

    const binding = await loadPaymentOrderBindingByOrderId({ orderId });
    if (!binding || binding.currency !== currency || Number(binding.amount) !== amount) {
      // The signed event may belong to another product/order from the same
      // Razorpay account. It must never unlock a TruthLoop report.
      return res.status(200).json({ received: true, ignored: true });
    }

    const report = await loadProtectedReportBySessionHash({
      sessionHash: binding.sessionHash,
      reportId: binding.reportId
    });
    if (!report) return res.status(500).json({ received: false, error: "bound_report_unavailable" });

    const entitlement = await grantReportEntitlementForSessionHash({
      sessionHash: binding.sessionHash,
      reportId: binding.reportId,
      orderId,
      paymentId,
      amount,
      currency
    });
    if (!entitlement.ok) return res.status(500).json({ received: false, error: "entitlement_persist_failed" });

    return res.status(200).json({ received: true, granted: true });
  } catch (error) {
    console.error("RAZORPAY_WEBHOOK_PROCESS_FAILED", { message: String(error?.message || error).slice(0, 160) });
    return res.status(500).json({ received: false, error: "webhook_processing_failed" });
  }
}


export default async function handler(req, res) {
  const url = new URL(req.url || "/api/security", "https://truthloop.in");
  const action = String(req.query?.action || url.searchParams.get("action") || "").toLowerCase();
  // Razorpay can use the clean endpoint URL without query-string support.
  // The signed webhook header distinguishes it from the browser session POST.
  if (req.method === "POST" && req.headers["x-razorpay-signature"]) return handleWebhook(req, res);
  if (action === "session") return handleSession(req, res);
  if (action === "webhook") return handleWebhook(req, res);
  if (action === "report" || req.method === "GET") return handleReport(req, res);
  securityCachePolicyHeaders(res);
  return res.status(404).json({ ok: false, error: "unknown_security_action" });
}
