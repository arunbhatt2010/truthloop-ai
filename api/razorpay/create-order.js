import Razorpay from "razorpay";
import {
  getAnonymousSessionToken,
  validateAnonymousSession,
  loadProtectedReport,
  hasReportEntitlement,
  savePaymentOrderBinding,
  securityCachePolicyHeaders
} from "../security.js";

const ALLOWED_ORIGINS = new Set(["https://truthloop.in", "https://www.truthloop.in"]);
const PRICE_CONFIG = {
  INR: { amount: 499, subunits: 49900 },
  USD: { amount: 9.99, subunits: 999 }
};

export default async function handler(req, res) {
  securityCachePolicyHeaders(res);
  const origin = req.headers.origin;
  if (origin && !ALLOWED_ORIGINS.has(origin)) return res.status(403).json({ error: "origin_not_allowed" });
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Credentials", "true");
  }
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ error: "method_not_allowed" });

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const token = getAnonymousSessionToken(req);
    const reportId = String(body.reportId || "").trim();
    if (!token || !await validateAnonymousSession({ token })) {
      return res.status(401).json({ error: "session_required", message: "Please refresh the page and try again." });
    }
    if (!reportId || !await loadProtectedReport({ token, reportId })) {
      return res.status(404).json({ error: "report_not_found", message: "The report session could not be verified. Please regenerate the report." });
    }
    if (await hasReportEntitlement({ token, reportId })) {
      return res.status(409).json({ error: "report_already_paid", message: "This report has already been unlocked. Refresh the page to open it." });
    }
    // Price region is derived on the server, never from a browser-controlled
    // country/currency field. Vercel supplies this IP country header to Functions.
    const visitorCountry = String(req.headers["x-vercel-ip-country"] || "").toUpperCase();
    if (!/^[A-Z]{2}$/.test(visitorCountry)) {
      return res.status(503).json({ error: "country_verification_unavailable", message: "We could not securely confirm your payment region. Please refresh and try again." });
    }
    const requiredCurrency = visitorCountry === "IN" ? "INR" : "USD";
    const currency = String(body.currency || "").toUpperCase();
    const config = PRICE_CONFIG[requiredCurrency];
    if (currency !== requiredCurrency || Number(body.amount) !== config.amount) {
      return res.status(400).json({
        error: "invalid_amount_or_currency",
        message: visitorCountry === "IN"
          ? "The India checkout price is ₹499 INR. Please refresh the page and try again."
          : "The international checkout price is $9.99 USD. Please refresh the page and try again."
      });
    }
    if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
      return res.status(500).json({ error: "payment_configuration_missing" });
    }

    const razorpay = new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
    const order = await razorpay.orders.create({
      amount: config.subunits,
      currency,
      receipt: `tl_${currency.toLowerCase()}_${Date.now()}`,
      notes: { product: "truthloop_loop7_report", price_currency: currency, report_id: reportId }
    });

    const binding = await savePaymentOrderBinding({
      token,
      orderId: order.id,
      reportId,
      amount: config.subunits,
      currency
    });
    if (!binding.ok) {
      // Without a durable server-side binding, the browser must not receive an order it can pay against.
      return res.status(503).json({ error: "payment_binding_unavailable", message: "Secure checkout is temporarily unavailable. Please try again." });
    }

    return res.status(200).json({ id: order.id, amount: order.amount, currency: order.currency, key: process.env.RAZORPAY_KEY_ID, reportId });
  } catch (error) {
    console.error("RAZORPAY_ORDER_CREATE_FAILED", { message: String(error?.message || error).slice(0, 180) });
    return res.status(500).json({ error: "order_failed", message: "Unable to create the Razorpay order." });
  }
}
