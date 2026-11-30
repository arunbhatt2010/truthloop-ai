/**
 * Retired legacy checkout endpoint.
 * Loop 7 report purchases must use /api/razorpay/create-order, which binds
 * the authoritative country price and Razorpay order to a protected report
 * and the visitor's HttpOnly anonymous session.
 */
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method !== "POST") return res.status(405).json({ error: "method_not_allowed" });
  return res.status(410).json({
    error: "legacy_checkout_retired",
    message: "Please use the secure report-specific TruthLoop checkout."
  });
}
