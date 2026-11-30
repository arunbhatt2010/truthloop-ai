import crypto from "crypto";
import Razorpay from "razorpay";
import {
  getAnonymousSessionToken,
  validateAnonymousSession,
  loadProtectedReport,
  loadPaymentOrderBinding,
  grantReportEntitlement,
  securityCachePolicyHeaders
} from "../security.js";

const ALLOWED_ORIGINS = new Set(["https://truthloop.in", "https://www.truthloop.in"]);
const EXPECTED_ORDERS = { INR: { amount: 49900 }, USD: { amount: 999 } };

export default async function handler(req, res) {
  securityCachePolicyHeaders(res);
  const origin = req.headers.origin;
  if (origin && !ALLOWED_ORIGINS.has(origin)) return res.status(403).json({ success: false, error: "origin_not_allowed" });
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Credentials", "true");
  }
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ success: false, error: "method_not_allowed" });

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      expected_currency,
      reportId
    } = body;
    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature || !reportId) {
      return res.status(400).json({ success: false, error: "missing_payment_fields" });
    }
    if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
      return res.status(500).json({ success: false, error: "payment_configuration_missing" });
    }

    const token = getAnonymousSessionToken(req);
    if (!token || !await validateAnonymousSession({ token })) {
      return res.status(401).json({ success: false, error: "session_required" });
    }
    // The order binding was created server-side with the country-appropriate
    // currency. Do not re-check geolocation here: a legitimate payer may retry
    // verification after changing networks or countries.
    const currency = String(expected_currency || "").toUpperCase();
    const expected = EXPECTED_ORDERS[currency];
    if (!expected) return res.status(400).json({ success: false, error: "unsupported_currency" });

    // The order was created by this same anonymous session for this exact report.
    const binding = await loadPaymentOrderBinding({
      token,
      orderId: razorpay_order_id,
      reportId: String(reportId),
      amount: expected.amount,
      currency
    });
    if (!binding) return res.status(403).json({ success: false, error: "payment_order_binding_mismatch" });
    if (!await loadProtectedReport({ token, reportId: String(reportId) })) {
      return res.status(404).json({ success: false, error: "report_not_found" });
    }

    if (!/^[a-f0-9]{64}$/i.test(String(razorpay_signature))) {
      return res.status(400).json({ success: false, error: "signature_verification_failed" });
    }
    const signatureBody = `${razorpay_order_id}|${razorpay_payment_id}`;
    const expectedSignature = crypto.createHmac("sha256", process.env.RAZORPAY_KEY_SECRET).update(signatureBody).digest("hex");
    const suppliedBuffer = Buffer.from(String(razorpay_signature), "hex");
    const expectedBuffer = Buffer.from(expectedSignature, "hex");
    if (suppliedBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(suppliedBuffer, expectedBuffer)) {
      return res.status(400).json({ success: false, error: "signature_verification_failed" });
    }

    const razorpay = new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
    const [order, payment] = await Promise.all([
      razorpay.orders.fetch(razorpay_order_id),
      razorpay.payments.fetch(razorpay_payment_id)
    ]);
    if (order.id !== razorpay_order_id || order.amount !== expected.amount || order.currency !== currency ||
        payment.order_id !== razorpay_order_id || payment.amount !== expected.amount || payment.currency !== currency ||
        order.notes?.report_id !== String(reportId)) {
      return res.status(400).json({ success: false, error: "payment_details_mismatch" });
    }
    if (payment.status !== "captured") {
      return res.status(409).json({
        success: false,
        paid: false,
        error: "payment_not_captured",
        message: "Payment is not captured yet. The report remains locked."
      });
    }

    // A captured payment is not enough by itself. Persist the entitlement before confirming success to the browser.
    const entitlement = await grantReportEntitlement({
      token,
      reportId: String(reportId),
      orderId: razorpay_order_id,
      paymentId: razorpay_payment_id,
      amount: payment.amount,
      currency: payment.currency
    });
    if (!entitlement.ok) {
      return res.status(503).json({ success: false, paid: false, error: "entitlement_store_unavailable", message: "Payment was received, but secure report access could not yet be confirmed. Please retry verification; do not pay again." });
    }

    return res.status(200).json({
      success: true,
      paid: true,
      reportId: String(reportId),
      amount: payment.amount,
      currency: payment.currency,
      method: payment.method || "unknown",
      payment_id: payment.id,
      order_id: payment.order_id
    });
  } catch (error) {
    console.error("RAZORPAY_PAYMENT_VERIFY_FAILED", { message: String(error?.message || error).slice(0, 180) });
    return res.status(500).json({ success: false, error: "verification_failed" });
  }
}
