# TruthLoop AI — Advanced Pre-Due Diligence Final Update

**Update date:** 28 December 2026  
**Scope:** coordinated replacement of the four supplied deployed files.

## Files included

- `index.html`
- `chat.js`
- `CrossEvidenceBrain.js`
- `EvidenceCompressionBrain.js`

## Main changes

### 1. CrossEvidenceBrain.js

- Added one shared Advanced-mode Apify reservation budget across review, LinkedIn and X actor dispatches.
- Default aggregate reserved maximum is USD 0.10 per Advanced investigation; it can be configured with `ADVANCED_APIFY_MAX_CHARGE_USD`.
- Actor dispatch is denied before the call when the configured maximum would exceed the remaining reservation budget.
- Website Apify fallback remains blocked for Advanced investigations; a primary PCF failure continues to fail closed.
- Apify credentials are sent using the Bearer Authorization header rather than a query-string token.

### 2. EvidenceCompressionBrain.js

- Replaced keyword-ranked text selection with source-position-balanced verbatim excerpts, preserving beginning, middle and ending portions of long source text.
- Combines distinct available body fields instead of selecting only the first non-empty field.
- Preserves no-permalink source records with explicit traceability status and source identifiers.
- Improves review/source metadata preservation and deep-signal provenance.
- Removed the destructive last-resort reduction that could leave evidence as tiny fragments. If minimum preservation budgets cannot fit, the package fails closed rather than silently corrupting evidence.
- Updated the ECB version banner to v30.0 to match its package version.

### 3. chat.js

- Requires structured JSON findings from the report model; free-form Markdown is no longer accepted as the authoritative finding data.
- Validates model output shape, finding status, evidence scope, confidence and arrays of source/slide references. Truncated or invalid output is rejected and can fall back to another configured provider.
- Renders report Markdown deterministically, with a single normalized finding heading and one `Sources:` line immediately below it.
- Adds evidence-scope-aware calibration. First-party evidence can support narrowly worded claims about what a deck states or what a company publicly represents; it does not automatically prove revenue, customers, legal status or operational performance.
- Keeps distinct records separate when they share a URL, and retains valid records that have no direct URL.
- Uses one canonical source registry in the model-facing evidence payload and avoids repeating the PPTX slide text in two forms.
- Reconstructs PPTX slide order from presentation relationships when available.
- Adds a final report consistency gate checking finding counts, status counts, source rows, source IDs, evidence-utilization counts and source-registry counts before save.
- Reconstructs machine-readable `report_json` findings from the final calibrated report so it matches the saved Markdown.

### 4. index.html

- Keeps source IDs visible even when a source has no direct permalink, instead of incorrectly presenting it as an unavailable source.
- Cleans duplicate heading markers in legacy reports.
- Explains that the private deck must be selected and validated again after an email-verification redirect; the deck is not persisted in browser storage merely to bridge the redirect.

## Tests performed

The following local checks passed on the updated files:

- Node syntax checks for `chat.js`, `CrossEvidenceBrain.js` and `EvidenceCompressionBrain.js`.
- JavaScript syntax checks for all 13 non-empty inline script blocks in `index.html` (16 script tags total, 3 empty).
- Regression harness covering malformed-heading normalization, URL-sharing and no-URL source records, source ID validation, claim-scope calibration, source-row placement, evidence utilization, final assessment counts, confidence aggregation, ECB excerpt preservation, multi-field evidence extraction, CEB aggregate actor-budget reservation and PPTX relationship-based slide order.
- Structural replay of the previously failing report: 13 findings normalized and counted, 55 registry entries retained, 15 source records cited, and source rows immediately below finding headings.

These are static and synthetic regression checks. They do not prove a live provider call, paid actor execution, Supabase policy behaviour, model factual accuracy or a successful Vercel deployment.

## Explicitly unchanged / outstanding

- `ADVANCED_TEMPORARY_PAYWALL_BYPASS = true` remains in both frontend and backend, intentionally. Do not deploy this build as a live paid-production flow until the bypass is disabled and payment verification is audited end-to-end.
- No Apify actors were run during this update; no paid live tests were performed.
- The source set did not include `PublicContentFetcher.js`, `masterBrain.js`, payment API implementations (`/api/advanced-create-order`, `/api/advanced-verify`), database schema/RLS policies, private storage policies or the 72-hour deletion worker/cron. Their behaviour remains unverified and was not modified.
- The actual 72-hour cleanup worker and object deletion must be verified separately; the supplied `chat.js` scheduling fields alone do not prove deletion occurs.
- PPTX raster images and embedded chart workbooks are not semantically interpreted by the current extraction path. PDF page-to-text mapping is not reliable. The report must continue to disclose those limits.
- The email-verification redirect requires the user to reselect and revalidate the deck. This is deliberate to avoid retaining a private pitch deck in client-side browser storage.

## Deployment note

These are complete updated file replacements, not incremental patches. Review the outstanding items above before deployment. No deployment was performed as part of this work.
