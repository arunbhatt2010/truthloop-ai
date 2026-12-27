/* =========================================================
   EVIDENCE COMPRESSION BRAIN v30.0 — TRACEABLE EVIDENCE PRESERVATION
   TruthLoop AI

   CONTRACT — downstream names intentionally preserved:
   - exported function: loadEvidenceCompressionBrain
   - output packageType: Loop7EvidencePackage
   - output field: loop7Package
   - output evidenceUniverse / sourceRegistry / sourceLinks
   - output compressionStats

   Pipeline:
   UniversalPublicEvidencePackage
          -> VALIDATE
          -> SELECT
          -> PRESERVE
          -> MEANINGFUL REDUCTION
          -> BUILD LOOP7 PACKAGE
          -> BUDGET CHECK
          -> usable package

   This brain does NOT call an AI/model and does NOT perform source
   discovery. PCF and CEB are responsible for upstream filtration.
   ========================================================= */

// Expanded for large public websites and multi-platform evidence packages.
// These are character limits, not provider token/context guarantees.
const MAX_TOTAL_PACKAGE_CHARS = 1600000;
const ECB_OUTPUT_LIMIT = 1600000;
const ECB_TRANSPORT_LIMIT = 1600000;
const MAX_PCF_WEBSITE_CONTENT_CHARS = 1500000;
const MAX_ADDITIONAL_PLATFORM_CONTENT_CHARS = 100000;
const MAX_INPUT_PACKAGE_CHARS = 10000000;

/*
 * Loop 7 transport boundary:
 * Select up to 100 checklist-relevant PCF website pages. Keep all page
 * content unchanged when it fits the combined budget; otherwise allocate
 * the combined budget by relevance and preserve every selected source URL.
 */
const MAX_WEBSITE_SOURCES = 100;
const MAX_WEBSITE_SCRAPER_SOURCES = Number.POSITIVE_INFINITY; // Legacy stream retained for compatibility; CEB website crawler is disabled.
const MAX_LINKEDIN_POSTS = 10;
const MIN_LINKEDIN_POSTS = 1;
const MAX_LINKEDIN_ARTICLES = 1; // Retain the latest collected LinkedIn article when available.
const MAX_X_POSTS = Number.POSITIVE_INFINITY;
const MAX_REDDIT_POSTS = 0;

const PACKAGE_VERSION = "30.0";
const MAX_CAPTERRA_REVIEW_RECORDS = 30; // legacy per-platform cap
const MAX_THIRD_PARTY_REVIEW_RECORDS = 75;
const MAX_CAPTERRA_REVIEW_CONTENT_CHARS = 2800;

// Apify evidence pause lifted on 28 Nov 2026. Accept the existing CEB
// LinkedIn, X and legacy website-scraper evidence streams as before.
const APIFY_SCRAPER_EVIDENCE_PAUSED = false;
const APIFY_SCRAPERS_PAUSED_THROUGH = null;

/* ---------------------------------------------------------
   BASIC HELPERS
--------------------------------------------------------- */

const cleanText = value =>
  typeof value === "string"
    ? value
        .replace(/\u0000/g, "")
        .replace(/\s+/g, " ")
        .trim()
    : "";

const firstText = (...values) => {
  for (const value of values) {
    const text = cleanText(value);
    if (text) return text;
  }
  return "";
};

const normalizeUrl = value => {
  const raw = cleanText(value);
  if (!/^https?:\/\//i.test(raw)) return "";
  try {
    return new URL(raw).toString();
  } catch {
    return raw;
  }
};

const getUrl = item =>
  normalizeUrl(
    item?.permalink ||
    item?.permalinkUrl ||
    item?.tweetUrl ||
    item?.tweet_url ||
    item?.twitterUrl ||
    item?.statusUrl ||
    item?.status_url ||
    item?.url ||
    item?.sourceUrl ||
    item?.canonicalUrl ||
    item?.profileUrl ||
    item?.profileURL ||
    item?.postUrl ||
    item?.post_url ||
    item?.articleUrl ||
    item?.link ||
    ""
  ) || null;

const getDate = item =>
  item?.createdAtIso ||
  item?.createdAt ||
  item?.created_at ||
  item?.created_utc ||
  item?.timestamp ||
  item?.publishedDate ||
  item?.publishedAt ||
  item?.published_at ||
  item?.datePublished ||
  item?.postedAt ||
  item?.updatedAt ||
  item?.date ||
  null;

// Publication date is deliberately distinct from fetch/collection/update dates.
// Website pages use only explicit publication metadata; social posts may use
// their canonical post-created timestamp when the platform exposes that field.
const getPublishedDate = item => {
  const nested = [item?.metadata, item?.structuredData, item?.jsonLd, item?.meta]
    .filter(value => value && typeof value === "object");
  const explicit = firstText(
    item?.publishedDate,
    item?.publishedAt,
    item?.published_at,
    item?.datePublished,
    item?.date_published,
    item?.articlePublishedTime,
    item?.publicationDate,
    ...nested.flatMap(value => [
      value?.publishedDate,
      value?.publishedAt,
      value?.published_at,
      value?.datePublished,
      value?.date_published,
      value?.articlePublishedTime,
      value?.publicationDate
    ])
  );
  if (explicit) return explicit;

  const sourceType = String(
    item?.sourceType || item?.platform || item?.sourcePlatform || item?.postType || ""
  ).toLowerCase();
  const url = String(getUrl(item) || "").toLowerCase();
  const isSocialPost = /linkedin|twitter|\bx\b|social|post|article/.test(sourceType) ||
    /linkedin\.com\/(?:posts|pulse)\//.test(url) ||
    /(?:^|\.)x\.com\//.test(url) ||
    /twitter\.com\//.test(url);

  if (isSocialPost) {
    return firstText(
      item?.createdAtIso,
      item?.postedAt,
      item?.createdAt,
      item?.created_at,
      item?.created_utc,
      item?.timestamp,
      item?.date
    ) || null;
  }

  return null;
};

const getId = item =>
  item?.id ??
  item?.id_str ??
  item?.tweetId ??
  item?.tweet_id ??
  item?.fullname ??
  item?.fullName ??
  item?._id ??
  item?.urn ??
  null;

const isDateLike = value =>
  value instanceof Date ||
  /^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(String(value || ""));

/* ---------------------------------------------------------
   MEANINGFUL SENTENCE REDUCTION

   Complete sentences are preferred. No blind character-ratio
   compression and no destructive 80/50/30/20/10/5/2 passes.
--------------------------------------------------------- */

const splitSentences = value =>
  cleanText(value)
    .split(/(?<=[.!?])\s+/)
    .map(item => item.trim())
    .filter(Boolean);

const scoreSentence = (sentence, index, total) => {
  let score = 0;

  if (/\b(i|we|my|our|me|us)\b/i.test(sentence)) score += 5;

  if (/\b(built|build|created|launched|worked|helped|served|developed|designed|tested|experimented|shipped|founded|learned|measured|implemented|published|sold|generated)\b/i.test(sentence)) {
    score += 4;
  }

  if (/\b(result|revenue|customer|client|user|product|company|founder|project|research|experience|achievement|milestone|lesson|problem|solution|focus|decision|process|system|strategy|failure|success|growth|traction|experiment|market|audience|business|technology|engineering)\b/i.test(sentence)) {
    score += 3;
  }

  if (/\b\d+(?:[.,]\d+)?(?:%|k|m|b)?\b/i.test(sentence)) score += 3;

  if (/:/.test(sentence)) score += 1;
  if (index === 0 || index === total - 1) score += 1;

  return score;
};

const preserveEvidenceExcerpt = (value, maxChars = 700) => {
  const text = cleanText(value);
  const limit = Math.max(0, Math.floor(Number(maxChars) || 0));
  if (!text || !limit) return null;
  if (text.length <= limit) return text;

  // Evidence text is not ranked by positive/negative/business keywords.
  // Retain evenly distributed verbatim windows so caveats and later passages
  // are less likely to disappear merely because they occur near the end.
  const marker = (index, total, from, to) =>
    `[Excerpt ${index}/${total}; extracted-text characters ${from + 1}-${to}]`;
  const windowCount = limit >= 1200 ? 4 : limit >= 500 ? 3 : 2;
  const markerBudget = windowCount * 60;
  const contentBudget = Math.max(windowCount, limit - markerBudget);
  const windowSize = Math.max(1, Math.floor(contentBudget / windowCount));
  const maxStart = Math.max(0, text.length - windowSize);
  const chunks = [];
  const usedRanges = new Set();

  for (let i = 0; i < windowCount; i++) {
    const ratio = windowCount === 1 ? 0 : i / (windowCount - 1);
    const start = Math.min(maxStart, Math.floor(maxStart * ratio));
    const end = Math.min(text.length, start + windowSize);
    const key = `${start}:${end}`;
    if (usedRanges.has(key)) continue;
    usedRanges.add(key);
    chunks.push(`${marker(chunks.length + 1, windowCount, start, end)}\n${text.slice(start, end)}`);
  }

  let output = chunks.join("\n\n");
  if (output.length > limit) output = output.slice(0, limit).trimEnd();
  return output;
};

// Signal summaries may be ranked; source evidence excerpts may not.
const meaningfulText = (value, maxChars = 700, maxSentences = 5) => {
  const text = cleanText(value);
  if (!text) return null;
  if (text.length <= maxChars) return text;
  const sentences = splitSentences(text);
  if (!sentences.length) return text.slice(0, maxChars).trim();
  const ranked = sentences
    .map((sentence, index) => ({ sentence, index, score: scoreSentence(sentence, index, sentences.length) }))
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const selected = [];
  let used = 0;
  for (const item of ranked) {
    if (selected.length >= maxSentences) break;
    const extra = item.sentence.length + (selected.length ? 1 : 0);
    if (used + extra > maxChars) continue;
    selected.push(item);
    used += extra;
  }
  if (!selected.length) return text.slice(0, maxChars).trim();
  return selected.sort((a, b) => a.index - b.index).map(item => item.sentence).join(" ").slice(0, maxChars).trim();
};

/* ---------------------------------------------------------
   INVESTIGATION-CHECKLIST WEBSITE PAGE SELECTION
   PCF and CEB retain the complete fetched page text. ECB first selects
   relevant pages using the 8-section public investigation checklist.
   Content is compressed later only when the combined website payload
   exceeds MAX_PCF_WEBSITE_CONTENT_CHARS.
--------------------------------------------------------- */
const WEBSITE_PAGE_CATEGORY_RULES = [
  { category: "financial_disclosures", weight: 150, pattern: /\b(investor relations?|annual reports?|financial results?|quarterly results?|financial statements?|profit and loss|balance sheets?|cash flow statements?|earnings releases?|shareholders?|stock information|funding disclosures?|credit ratings?|prospectus|sec filings?|10-k|10-q)\b/i },
  { category: "customer_validation", weight: 145, pattern: /\b(case studies|customer stories|client stories|our customers|customers|clients|testimonials?|reviews?|success stories|customer success|deployments?|customer results)\b/i },
  { category: "leadership_and_governance", weight: 135, pattern: /\b(about us|our story|company overview|leadership|founders?|management team|board of directors|board members|executive team|governance|ownership)\b/i },
  { category: "products_and_services", weight: 125, pattern: /\b(products?|services?|solutions?|platform|features?|use cases?|industries served|how it works|product overview)\b/i },
  { category: "business_model_and_pricing", weight: 118, pattern: /\b(pricing|plans|subscriptions?|billing|business model|licensing|fees|rates|packages)\b/i },
  { category: "partnerships_and_ecosystem", weight: 112, pattern: /\b(partners?|partnerships?|alliances?|integrations?|ecosystem|resellers?|distributors?)\b/i },
  { category: "technology_and_ip", weight: 108, pattern: /\b(technology|engineering|developer|api reference|documentation|architecture|research and development|r\s*&\s*d|patents?|intellectual property|open source|changelog|release notes)\b/i },
  { category: "operations_and_delivery", weight: 104, pattern: /\b(operations?|delivery|implementation|workflows?|processes?|manufacturing|facilities|supply chain|logistics|service levels?|sla)\b/i },
  { category: "risk_security_compliance", weight: 102, pattern: /\b(security|trust center|compliance|certifications?|privacy|risk management|business continuity|disaster recovery|incident response|code of conduct|regulatory disclosures?)\b/i },
  { category: "news_and_execution_history", weight: 96, pattern: /\b(news|press releases?|announcements?|milestones?|launches?|events?|acquisitions?|media coverage|company updates|blog|insights)\b/i },
  { category: "careers_and_hiring", weight: 84, pattern: /\b(careers?|jobs|hiring|open positions|life at|our people|employee stories|graduate programs)\b/i },
  { category: "market_and_positioning", weight: 78, pattern: /\b(market|industry insights|competitive|why choose us|differentiators?|analyst reports?|market research)\b/i },
  { category: "contact_and_support", weight: 35, pattern: /\b(contact us|support|help center|faqs?|locations?|customer service)\b/i }
];

const SECTION_BY_PAGE_CATEGORY = {
  financial_disclosures: ["02", "05", "06", "07", "08"],
  customer_validation: ["03", "04", "05", "07", "08"],
  leadership_and_governance: ["01", "02", "05", "06", "07", "08"],
  products_and_services: ["01", "02", "03", "04", "08"],
  business_model_and_pricing: ["02", "04", "05", "07", "08"],
  partnerships_and_ecosystem: ["03", "05", "06", "07", "08"],
  technology_and_ip: ["02", "03", "04", "05", "07"],
  operations_and_delivery: ["03", "04", "06", "07", "08"],
  risk_security_compliance: ["02", "04", "05", "06", "07", "08"],
  news_and_execution_history: ["02", "03", "06", "07", "08"],
  careers_and_hiring: ["01", "03", "04", "06", "07"],
  market_and_positioning: ["01", "02", "04", "05", "08"],
  contact_and_support: ["01", "05", "07"],
  general_company_information: ["01", "02", "03", "04", "08"]
};

const classifyChecklistPage = source => {
  const content = rawEvidenceText(source);
  const title = firstText(source?.title, source?.headline);
  const url = getUrl(source) || "";
  const searchable = `${source?.pageCategory || ""} ${Array.isArray(source?.pageCategories) ? source.pageCategories.join(" ") : ""} ${title} ${url} ${content.slice(0, 9000)}`;
  const matchedRules = WEBSITE_PAGE_CATEGORY_RULES.filter(rule => rule.pattern.test(searchable));
  const detected = matchedRules.map(rule => rule.category);
  const existingCategories = Array.isArray(source?.investigationCategories)
    ? source.investigationCategories
    : (Array.isArray(source?.pageCategories) ? source.pageCategories : []);
  const pageCategories = [...new Set([
    ...existingCategories,
    ...detected,
    ...(SECTION_BY_PAGE_CATEGORY[source?.pageCategory] ? [source.pageCategory] : [])
  ])].filter(category => !!SECTION_BY_PAGE_CATEGORY[category]);
  const validCategory = SECTION_BY_PAGE_CATEGORY[source?.pageCategory]
    ? source.pageCategory
    : (pageCategories[0] || "general_company_information");
  const mergedCategories = pageCategories.length ? pageCategories : ["general_company_information"];
  const legacySections = mergedCategories.flatMap(category => SECTION_BY_PAGE_CATEGORY[category] || []);
  return {
    pageCategory: validCategory,
    pageCategories: mergedCategories,
    investigationCategories: mergedCategories,
    investigationSections: [...new Set([
      ...(Array.isArray(source?.investigationSections) ? source.investigationSections : []),
      ...(legacySections.length ? legacySections : SECTION_BY_PAGE_CATEGORY.general_company_information)
    ])]
  };
};

const scoreChecklistPage = source => {
  const classified = classifyChecklistPage(source);
  const content = rawEvidenceText(source);
  const title = firstText(source?.title, source?.headline);
  const categoryWeight = WEBSITE_PAGE_CATEGORY_RULES.find(rule => rule.category === classified.pageCategory)?.weight || 20;
  let score = categoryWeight + sourceScore(source, "website");
  if (title.length > 8) score += 5;
  if (content.length >= 2500) score += 20;
  else if (content.length >= 1000) score += 12;
  else if (content.length < 350) score -= 12;
  if (/\b(202[0-9]|19[89][0-9])\b/.test(content)) score += 7;
  if (/\b(\d+(?:[.,]\d+)?\s?(?:%|million|billion|crore|lakh|thousand|users?|customers?|clients?|employees?|projects?))\b/i.test(content)) score += 12;
  if (/\b(delivered|deployed|launched|implemented|renewed|retained|audited|certified|filed|acquired|partnered|shipped)\b/i.test(content)) score += 10;
  return { ...classified, score, contentChars: content.length };
};

const selectChecklistWebsitePages = (items, limit = MAX_WEBSITE_SOURCES) => {
  const deduped = new Map();
  for (const source of Array.isArray(items) ? items : []) {
    if (!source || typeof source !== "object") continue;
    const url = getUrl(source);
    const key = url || `${firstText(source?.title)}:${rawEvidenceText(source).slice(0, 100)}`;
    const existing = deduped.get(key);
    if (!existing || rawEvidenceText(source).length > rawEvidenceText(existing).length) deduped.set(key, source);
  }

  const ranked = [...deduped.values()].map((source, index) => {
    const assessment = scoreChecklistPage(source);
    return {
      source,
      index,
      ...assessment,
      url: getUrl(source),
      score: assessment.score
    };
  }).sort((a, b) => b.score - a.score || b.contentChars - a.contentChars || a.index - b.index);

  const selected = [];
  const selectedKeys = new Set();
  const uncovered = new Set(ranked.flatMap(item => item.pageCategories || [item.pageCategory || "general_company_information"]));
  const remaining = [...ranked];

  // Greedy set-cover selection protects every detected category, including
  // secondary categories on pages that serve more than one purpose.
  while (uncovered.size && remaining.length && selected.length < limit) {
    remaining.sort((a, b) => {
      const aCoverage = (a.pageCategories || [a.pageCategory]).filter(category => uncovered.has(category)).length;
      const bCoverage = (b.pageCategories || [b.pageCategory]).filter(category => uncovered.has(category)).length;
      return (b.score + bCoverage * 35) - (a.score + aCoverage * 35);
    });
    const item = remaining.shift();
    const key = item.url || `${item.source?.title}:${item.index}`;
    if (selectedKeys.has(key)) continue;
    selected.push(item);
    selectedKeys.add(key);
    for (const category of (item.pageCategories || [item.pageCategory])) uncovered.delete(category);
  }
  for (const item of ranked) {
    const key = item.url || `${item.source?.title}:${item.index}`;
    if (selected.length >= limit || selectedKeys.has(key)) continue;
    selected.push(item);
    selectedKeys.add(key);
  }

  const sources = selected.map(item => ({
    ...item.source,
    pageCategory: item.pageCategory,
    pageCategories: item.pageCategories,
    investigationSections: item.investigationSections,
    investigationCategories: item.pageCategories,
    selectionScore: item.score,
    selectionReason: `Selected for public investigation checklist coverage: ${item.pageCategory}; relevant sections ${item.investigationSections.join(", ")}.`
  }));
  const categoryCounts = sources.reduce((counts, source) => {
    const category = source.pageCategory || "general_company_information";
    counts[category] = (counts[category] || 0) + 1;
    return counts;
  }, {});
  return {
    sources,
    available: deduped.size,
    selected: sources.length,
    omitted: Math.max(0, deduped.size - sources.length),
    categoryCounts,
    originalContentChars: sources.reduce((sum, source) => sum + rawEvidenceText(source).length, 0)
  };
};

const compressWebsitePageToBudget = (content, maxChars) => {
  const original = String(content || "");
  if (!original || original.length <= maxChars) return original;
  return preserveEvidenceExcerpt(original, Math.max(250, maxChars)) || original.slice(0, Math.max(250, maxChars));
};

// Allocate the combined website-content budget without needlessly cutting
// short pages. Every selected page first receives a baseline allowance; the
// remaining budget is distributed by checklist relevance and remaining size.
const allocateWebsitePageBudgets = (sources = [], totalBudget = MAX_PCF_WEBSITE_CONTENT_CHARS) => {
  const items = (Array.isArray(sources) ? sources : []).map((source, index) => ({
    source,
    index,
    id: source?.sourceId || getUrl(source) || `website-page-${index}`,
    length: String(source?.content || "").length,
    weight: Math.max(1, Number(source?.selectionScore) || 1)
  })).filter(item => item.length > 0);
  const originalChars = items.reduce((sum, item) => sum + item.length, 0);
  const budgets = new Map();
  if (originalChars <= totalBudget) {
    for (const item of items) budgets.set(item.id, item.length);
    return { budgets, originalChars, allocatedChars: originalChars, compressionRequired: false };
  }

  const baselinePerPage = 2500;
  let remainingBudget = Math.max(0, totalBudget);
  const active = [];
  for (const item of items) {
    const baseline = Math.min(item.length, baselinePerPage);
    budgets.set(item.id, baseline);
    remainingBudget -= baseline;
    if (item.length > baseline) active.push({ ...item, remaining: item.length - baseline });
  }
  remainingBudget = Math.max(0, remainingBudget);

  // Weighted water-filling: pages with stronger checklist relevance receive
  // more of the remaining characters, while shorter pages can stay complete.
  let pool = active;
  while (remainingBudget > 0 && pool.length) {
    const totalWeight = pool.reduce((sum, item) => sum + item.weight, 0);
    let spent = 0;
    const nextPool = [];
    for (const item of pool) {
      const share = Math.floor(remainingBudget * item.weight / totalWeight);
      const grant = Math.min(item.remaining, share);
      if (grant > 0) {
        budgets.set(item.id, (budgets.get(item.id) || 0) + grant);
        item.remaining -= grant;
        spent += grant;
      }
      if (item.remaining > 0) nextPool.push(item);
    }
    remainingBudget -= spent;
    if (remainingBudget > 0 && nextPool.length) {
      // Distribute integer-division remainder one character at a time.
      nextPool.sort((a, b) => b.weight - a.weight || a.index - b.index);
      for (const item of nextPool) {
        if (remainingBudget <= 0) break;
        if (item.remaining <= 0) continue;
        budgets.set(item.id, (budgets.get(item.id) || 0) + 1);
        item.remaining -= 1;
        remainingBudget -= 1;
        spent += 1;
      }
    }
    if (spent <= 0) break;
    pool = nextPool.filter(item => item.remaining > 0);
  }

  const allocatedChars = [...budgets.values()].reduce((sum, value) => sum + value, 0);
  return { budgets, originalChars, allocatedChars, compressionRequired: true };
};

/* ---------------------------------------------------------
   SOURCE EXTRACTION
--------------------------------------------------------- */

const collectEvidenceText = source => {
  if (!source || typeof source !== "object") return "";
  const candidates = [
    source?.visibleText,
    source?.fullText,
    source?.full_text,
    source?.selftext,
    source?.body,
    source?.postText,
    source?.publicEvidence?.content,
    source?.publicEvidence?.evidence,
    source?.publicEvidence?.observation,
    source?.content,
    source?.contentSnippet,
    source?.description,
    source?.summary,
    source?.text,
    source?.headline
  ];
  const seen = new Set();
  const parts = [];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const text = cleanText(candidate);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    parts.push(text);
  }
  return parts.join("\n\n");
};

const extractEvidenceText = (source, maxChars = 700, maxSentences = 5) =>
  preserveEvidenceExcerpt(collectEvidenceText(source), maxChars);

const rawEvidenceText = source => cleanText(collectEvidenceText(source));

const sourceScore = (source, kind = "website") => {
  const text = collectEvidenceText(source);

  let score = Math.min(text.length / 500, 10);

  if (source?.publicEvidence) score += 4;
  if (Array.isArray(source?.posts) && source.posts.length) score += 2;
  if (Array.isArray(source?.articles) && source.articles.length) score += 2;

  const url = getUrl(source) || "";
  if (kind === "website") {
    if (/\b(about|product|solution|problem|research|blog|article|founder|company)\b/i.test(url)) score += 3;
    if (/\b(privacy|terms|cookie|login|signup|contact)\b/i.test(url)) score -= 5;
  }

  if (getDate(source)) score += 1;
  return score;
};

const selectSources = (items, limit, kind) =>
  (Array.isArray(items) ? items : [])
    .filter(item => item && typeof item === "object")
    .map((item, index) => ({ item, index, score: sourceScore(item, kind) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map(entry => entry.item);

const selectLinkedInItems = (items, limit) =>
  (Array.isArray(items) ? items : [])
    .filter(item => item && typeof item === "object")
    .map((item, index) => ({
      item,
      index,
      date: String(getDate(item) || ""),
      score: sourceScore(item, "linkedin")
    }))
    .sort((a, b) =>
      b.date.localeCompare(a.date) ||
      b.score - a.score ||
      a.index - b.index
    )
    .slice(0, limit)
    .map(entry => entry.item);

/* ---------------------------------------------------------
   SIGNAL REDUCTION

   Signals are already evidence-grounded by CEB. Preserve the
   strongest signal text rather than recursively carrying the
   entire upstream signal object.
--------------------------------------------------------- */

const SIGNAL_KEYS = [
  "identity",
  "positioning",
  "niches",
  "expertiseSignals",
  "audienceSignals",
  "businessSignals",
  "creatorSignals",
  "contentPatternSignals",
  "proofSignals",
  "topics",
  "recurringTopics",
  "behavioralSignals",
  "contradictions",
  "crossSourceSignals",
  "deepSignalFamilies",
  "deepSignalCount",
  "deepSignalFamilyCount",
  "signalConfidence"
];

const signalText = item => {
  if (typeof item === "string") return cleanText(item);
  if (!item || typeof item !== "object") return "";

  return firstText(
    item?.signal,
    item?.observation,
    item?.evidence,
    item?.basis,
    item?.reason,
    item?.rationale,
    item?.description,
    item?.text,
    item?.summary,
    item?.value,
    item?.label
  );
};

const reduceSignalFamily = (value, limit = 1) => {
  if (!Array.isArray(value)) return value;

  const out = [];
  const seen = new Set();

  for (const item of value) {
    const text = meaningfulText(signalText(item), 300, 2);
    if (!text) continue;

    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    if (typeof item === "string") {
      out.push(text);
    } else {
      out.push({
        signal: text
      });
    }

    if (out.length >= limit) break;
  }

  return out;
};


/* ---------------------------------------------------------
   DEEP SIGNAL FAMILY REDUCTION
   CEB supplies 10 families x 10 meaningful members.
   ECB compresses those members into one traceable,
   meaningful family-level signal per family.
   --------------------------------------------------------- */

const reduceDeepSignalFamilies = (deepFamilies = {}) => {
  if (!deepFamilies || typeof deepFamilies !== "object") return {};

  const output = {};

  for (const [family, membersValue] of Object.entries(deepFamilies)) {
    if (!Array.isArray(membersValue) || !membersValue.length) continue;

    const members = membersValue
      .filter(item => item && typeof item === "object")
      .slice(0, 10);

    if (!members.length) continue;

    const findings = members
      .map(item =>
        firstText(
          item?.finding,
          item?.signal,
          item?.observation,
          item?.evidence,
          item?.basis
        )
      )
      .filter(Boolean);

    const basis = members
      .map(item => firstText(item?.basis, item?.rationale, item?.reason))
      .filter(Boolean);

    const sourceUrls = [
      ...new Set(
        members.flatMap(item =>
          Array.isArray(item?.supportingSourceUrls)
            ? item.supportingSourceUrls
            : []
        )
      )
    ].filter(Boolean);

    const confidenceValues = members
      .map(item => Number(item?.confidence))
      .filter(Number.isFinite);

    const averageConfidence =
      confidenceValues.length
        ? confidenceValues.reduce((sum, value) => sum + value, 0) /
          confidenceValues.length
        : 0.84;

    const strongest =
      members
        .slice()
        .sort(
          (a, b) =>
            Number(b?.confidence || 0) - Number(a?.confidence || 0)
        )[0] || members[0];

    output[family] = {
      family,
      memberCount: members.length,
      finding: meaningfulText(
        [...new Set(findings)].join(" "),
        600,
        4
      ),
      basis: meaningfulText(
        [...new Set(basis)].join(" "),
        500,
        4
      ),
      supportingSourceUrls: sourceUrls.slice(0, 10),
      confidence: confidenceValues.length
        ? Number(Math.min(0.98, Math.max(0, averageConfidence)).toFixed(2))
        : null
    };
  }

  return output;
};

const reduceSignals = rawSignals => {
  const source =
    rawSignals && typeof rawSignals === "object"
      ? rawSignals
      : {};

  const output = {};

  for (const key of SIGNAL_KEYS) {
    if (!(key in source)) continue;

    if (key === "identity") {
      const identity = source.identity;
      if (identity && typeof identity === "object") {
        output.identity = {};
        for (const [name, value] of Object.entries(identity)) {
          const text = meaningfulText(value, 220, 2);
          if (text) output.identity[name] = text;
        }
      } else if (identity) {
        output.identity = meaningfulText(identity, 300, 2);
      }
      continue;
    }

    if (key === "signalConfidence") {
      output.signalConfidence = source.signalConfidence;
      continue;
    }

    if (key === "deepSignalFamilies") {
      output.deepSignalFamilies =
        reduceDeepSignalFamilies(source.deepSignalFamilies);
      continue;
    }

    if (key === "deepSignalCount" || key === "deepSignalFamilyCount") {
      output[key] = source[key];
      continue;
    }

    if (Array.isArray(source[key])) {
      const reduced = reduceSignalFamily(source[key], 5);
      if (reduced.length) output[key] = reduced;
    } else if (source[key] && typeof source[key] === "object") {
      const text = signalText(source[key]);
      if (text) output[key] = [{ signal: meaningfulText(text, 300, 2) }];
    }
  }

  return output;
};

/* ---------------------------------------------------------
   GITHUB REDUCTION

   Preserve one GitHub source, but do not carry the full PCF object
   (links/headings/social metadata can be extremely large).
--------------------------------------------------------- */

const buildGithubEvidence = source => {
  if (!source || typeof source !== "object") return null;

  const result = {
    sourceId: null,
    sourceType: "github",
    name: firstText(source?.name, source?.title).slice(0, 180) || null,
    title: firstText(source?.title, source?.name).slice(0, 220) || null,
    url: getUrl(source),
    date: getDate(source),
    description: preserveEvidenceExcerpt(
      firstText(source?.description, source?.summary),
      500
    ),
    content: extractEvidenceText(source, 6000, 60)
  };

  if (source?.owner) {
    result.owner = firstText(
      typeof source.owner === "string"
        ? source.owner
        : source.owner?.login || source.owner?.name
    ).slice(0, 120) || null;
  }

  if (source?.language) {
    result.language = firstText(source.language).slice(0, 80) || null;
  }

  if (source?.stars != null) result.stars = source.stars;
  if (source?.forks != null) result.forks = source.forks;

  return result;
};

/* ---------------------------------------------------------
   PACKAGE VALIDATION
--------------------------------------------------------- */

const resolveUniversalPackage = publicEvidencePackage => {
  if (
    publicEvidencePackage?.universalPackage &&
    typeof publicEvidencePackage.universalPackage === "object"
  ) {
    return publicEvidencePackage.universalPackage;
  }

  return publicEvidencePackage && typeof publicEvidencePackage === "object"
    ? publicEvidencePackage
    : null;
};

const validateUniversalPackage = universalPackage => {
  if (!universalPackage || typeof universalPackage !== "object") {
    return {
      valid: false,
      reason: "Universal public evidence package is missing."
    };
  }

  const hasEvidenceContainer =
    !!universalPackage.websiteEvidence ||
    !!universalPackage.linkedinEvidence ||
    !!universalPackage.githubEvidence ||
    !!universalPackage.xEvidence ||
    !!universalPackage.redditEvidence ||
    !!universalPackage.reviewEvidence ||
    !!universalPackage.capterraEvidence ||
    !!universalPackage.signalSignals ||
    !!universalPackage.geminiSignals ||
    !!universalPackage.signalMaster;

  if (!hasEvidenceContainer) {
    return {
      valid: false,
      reason: "Universal public evidence package contains no recognized evidence containers."
    };
  }

  return { valid: true };
};

/* ---------------------------------------------------------
   MAIN — NAME PRESERVED EXACTLY
--------------------------------------------------------- */

async function loadEvidenceCompressionBrain({
  truthLoopPackage = {},
  publicEvidencePackage = {},
  advancedMode = false
} = {}) {
  console.log("ECB_START");
  console.log("ECB_INVESTIGATION_MODE", JSON.stringify({ advancedMode: !!advancedMode, sourceRegistryPreservation: true }));

  // A primary-source collection failure is a terminal investigation state.
  // Never convert it into an evidence package or pass it to the report model.
  if (publicEvidencePackage?.investigationFailure === true || publicEvidencePackage?.failure?.code === "PRIMARY_INVESTIGATION_FAILED") {
    const failure = publicEvidencePackage?.failure || {
      code: "PRIMARY_INVESTIGATION_FAILED",
      stage: "evidence_compression",
      reasonCode: "PRIMARY_SOURCE_UNAVAILABLE",
      reasonLabel: "The primary public source could not be examined.",
      userMessage: "TruthLoop AI could not collect usable public content from the submitted URL. No investigation report has been generated.",
      recommendedAction: "Check the URL or submit another supported public URL.",
      supportedSourcesMessage: "TruthLoop AI currently supports investigations through public websites, GitHub, LinkedIn and X. Other platforms are not currently supported."
    };
    console.warn("ECB_PRIMARY_INVESTIGATION_FAILURE_PASSTHROUGH", JSON.stringify({ reasonCode: failure.reasonCode || null, requestedUrl: failure.requestedUrl || null }));
    return {
      success: false,
      investigationFailure: true,
      failure,
      reason: failure.userMessage || "Primary source collection failed.",
      loop7Package: null
    };
  }

  const universalPackage =
    resolveUniversalPackage(publicEvidencePackage);

  const originalUniversalSize = universalPackage
    ? JSON.stringify(universalPackage).length
    : 0;

  console.log(
    "ECB_INPUT_SIZE_AUDIT",
    JSON.stringify({
      originalChars: originalUniversalSize,
      inputBudget: MAX_INPUT_PACKAGE_CHARS
    })
  );

  if (!publicEvidencePackage?.success) {
    console.error("ECB_VALIDATE_FAILED", "Public evidence package is not successful.");
    return {
      success: false,
      reason: "No public evidence",
      loop7Package: null
    };
  }

  // Defense-in-depth: if a failure-marked page somehow reaches ECB inside a
  // nominally successful package, stop only when it is the submitted primary
  // source. Failed secondary pages must not cancel an otherwise valid report.
  const primarySourceUrl = String(universalPackage?.primarySource || universalPackage?.primaryUrl || "");
  const primaryWebsiteSource = (Array.isArray(universalPackage?.websiteEvidence?.sources)
    ? universalPackage.websiteEvidence.sources
    : []).find(source => {
      const candidate = String(source?.requestedUrl || source?.sourceUrl || source?.canonicalUrl || "");
      if (!candidate || !primarySourceUrl) return false;
      try { return new URL(candidate).origin + new URL(candidate).pathname === new URL(primarySourceUrl).origin + new URL(primarySourceUrl).pathname; }
      catch { return candidate === primarySourceUrl; }
    }) || null;

  const primaryContent = String(primaryWebsiteSource?.visibleText || primaryWebsiteSource?.content || "").replace(/\s+/g, " ").trim();
  const primaryMeaningfulChars =
    String(primaryWebsiteSource?.description || "").length +
    primaryContent.length +
    (Array.isArray(primaryWebsiteSource?.headings) ? primaryWebsiteSource.headings.join(" ").length : 0) +
    (Array.isArray(primaryWebsiteSource?.posts) ? primaryWebsiteSource.posts.reduce((sum, item) => sum + String(item?.text || item?.description || item?.title || "").length, 0) : 0) +
    (Array.isArray(primaryWebsiteSource?.articles) ? primaryWebsiteSource.articles.reduce((sum, item) => sum + String(item?.text || item?.description || item?.title || "").length, 0) : 0);
  const primaryFailureText = /sorry[, ]+something went wrong|we(?:'|’)re working on getting this fixed|access denied|request blocked|temporarily unavailable|service unavailable|verify (?:that )?you are human|this page isn(?:'|’)t available|robot check|to discuss automated access to amazon|automated access to amazon|enter the characters you see below|type the characters you see in this image|we just need to make sure you(?:'|’)re not a robot|verify (?:that )?you(?:'|’)re not a robot|complete the security check|human verification required|your request has been blocked|attention required[!|: ]+cloudflare|checking your browser before accessing|enable javascript and cookies to continue/i.test(primaryContent);
  const primaryErrorTitle = /^(error|access denied|request blocked|page unavailable|service unavailable)$/i.test(String(primaryWebsiteSource?.title || "").trim());
  const primaryLoginRedirect = /\/(?:login|log-in|signin|sign-in|checkpoint|auth)(?:\/|$)/i.test(String(primaryWebsiteSource?.finalUrl || primaryWebsiteSource?.sourceUrl || ""));
  if (primaryWebsiteSource && (primaryWebsiteSource.fetchFailure || primaryLoginRedirect || ((primaryFailureText || primaryErrorTitle) && primaryContent.length < 2400) || primaryMeaningfulChars < 35)) {
    const inferredReasonCode = primaryLoginRedirect
      ? "LOGIN_REDIRECT"
      : (primaryFailureText || primaryErrorTitle)
        ? "PLATFORM_ERROR_PAGE"
        : "NO_USABLE_PUBLIC_CONTENT";
    const failure = primaryWebsiteSource.fetchFailure || {
      code: "PRIMARY_INVESTIGATION_FAILED",
      stage: "evidence_compression",
      reasonCode: inferredReasonCode,
      reasonLabel: primaryLoginRedirect ? "The URL redirected to a login page." : (inferredReasonCode === "PLATFORM_ERROR_PAGE" ? "The primary URL returned an error page instead of usable content." : "The primary page contained no substantive public content."),
      userMessage: primaryLoginRedirect
        ? "The submitted URL redirected to a login or authentication page. The actual public content could not be examined, so no report has been generated."
        : (inferredReasonCode === "PLATFORM_ERROR_PAGE"
          ? "The submitted URL returned a platform-generated error page rather than usable public content. The error page is not treated as investigation evidence, and no report has been generated."
          : "The submitted URL returned too little substantive public content for a reliable investigation. No report has been generated."),
      technicalDetail: primaryContent.slice(0, 500) || String(primaryWebsiteSource?.error || "Primary source response was unusable."),
      requestedUrl: primaryWebsiteSource?.requestedUrl || primarySourceUrl,
      finalUrl: primaryWebsiteSource?.finalUrl || primaryWebsiteSource?.sourceUrl || null,
      retryable: false,
      recommendedAction: "Check that the URL opens publicly without a login, then retry or submit another supported public URL.",
      supportedSourcesMessage: "TruthLoop AI currently supports investigations through public websites, GitHub, LinkedIn and X. Other platforms are not currently supported."
    };
    console.warn("ECB_PRIMARY_SOURCE_VALIDATION_FAILED", JSON.stringify({ reasonCode: failure.reasonCode || null, requestedUrl: failure.requestedUrl || primarySourceUrl }));
    return {
      success: false,
      investigationFailure: true,
      failure,
      reason: failure.userMessage || "The primary source is not usable.",
      loop7Package: null
    };
  }

  if (originalUniversalSize > MAX_INPUT_PACKAGE_CHARS) {
    console.error(
      "ECB_INPUT_BUDGET_EXCEEDED",
      JSON.stringify({
        originalChars: originalUniversalSize,
        maxAllowed: MAX_INPUT_PACKAGE_CHARS
      })
    );

    return {
      success: false,
      reason: "Universal public evidence package exceeds the 10,000,000-character input budget.",
      loop7Package: null
    };
  }

  const validation = validateUniversalPackage(universalPackage);
  if (!validation.valid) {
    console.error("ECB_VALIDATE_FAILED", validation.reason);
    return {
      success: false,
      reason: validation.reason,
      loop7Package: null
    };
  }

  /* -------------------------------------------------------
     1 + 2. SELECT
  ------------------------------------------------------- */

  // PCF website pages and additive CEB website-scraper pages are
  // separate evidence streams. Keep both streams distinct in the
  // final package and source registry.
  const websiteInput = Array.isArray(universalPackage?.websiteEvidence?.sources)
    ? universalPackage.websiteEvidence.sources
    : [];
  const rawWebsiteScraperInput = Array.isArray(universalPackage?.websiteScraperEvidence?.sources)
    ? universalPackage.websiteScraperEvidence.sources
    : [];
  const websiteScraperInput = APIFY_SCRAPER_EVIDENCE_PAUSED ? [] : rawWebsiteScraperInput;
  const websiteTopicCollectionStatus = !APIFY_SCRAPER_EVIDENCE_PAUSED && universalPackage?.websiteScraperEvidence?.topicCollectionStatus && typeof universalPackage.websiteScraperEvidence.topicCollectionStatus === "object"
    ? universalPackage.websiteScraperEvidence.topicCollectionStatus
    : {};

  const websitePageSelection = selectChecklistWebsitePages(
    websiteInput,
    MAX_WEBSITE_SOURCES
  );
  const websiteSourcesInput = websitePageSelection.sources;
  const websiteScraperSourcesInput = selectSources(
    websiteScraperInput,
    MAX_WEBSITE_SCRAPER_SOURCES,
    "website"
  );

  const rawLinkedinEvidence =
    universalPackage?.linkedinEvidence &&
    typeof universalPackage.linkedinEvidence === "object"
      ? universalPackage.linkedinEvidence
      : {};
  const linkedinEvidence = APIFY_SCRAPER_EVIDENCE_PAUSED ? {} : rawLinkedinEvidence;

  const linkedinSource =
    linkedinEvidence?.source &&
    typeof linkedinEvidence.source === "object"
      ? linkedinEvidence.source
      : {};

  // Preserve an actually collected LinkedIn profile as a traceable source.
  // A URL-only placeholder is not evidence and must not create a source record.
  const linkedinProfileCandidate =
    (linkedinEvidence?.profile && typeof linkedinEvidence.profile === "object" ? linkedinEvidence.profile : null) ||
    (linkedinSource?.linkedinProfile && typeof linkedinSource.linkedinProfile === "object" ? linkedinSource.linkedinProfile : null) ||
    (linkedinSource?.profile && typeof linkedinSource.profile === "object" ? linkedinSource.profile : null);
  const hasLinkedInProfileDetails = !!(linkedinProfileCandidate && [
    linkedinProfileCandidate.name, linkedinProfileCandidate.fullName,
    linkedinProfileCandidate.headline, linkedinProfileCandidate.about,
    linkedinProfileCandidate.description, linkedinProfileCandidate.summary,
    linkedinProfileCandidate.bio, linkedinProfileCandidate.currentCompany,
    linkedinProfileCandidate.company, linkedinProfileCandidate.location,
    linkedinProfileCandidate.industry, linkedinProfileCandidate.website,
    linkedinProfileCandidate.websiteUrl, linkedinProfileCandidate.followersCount,
    linkedinProfileCandidate.followers, linkedinProfileCandidate.connectionsCount,
    linkedinProfileCandidate.connections, linkedinProfileCandidate.employeeCount,
    linkedinProfileCandidate.companySize, linkedinProfileCandidate.size
  ].some(value => value !== null && value !== undefined && String(value).trim() !== ""));
  const profileInput = hasLinkedInProfileDetails ? linkedinProfileCandidate : null;

  const postsInput =
    Array.isArray(linkedinEvidence?.posts)
      ? linkedinEvidence.posts
      : Array.isArray(linkedinSource?.posts)
        ? linkedinSource.posts
        : [];

  // Preserve the latest collected LinkedIn article as a separate evidence item.
  // The Actor already normalizes article rows; ECB selects at most one latest item.
  const articlesInput =
    Array.isArray(linkedinEvidence?.articles)
      ? linkedinEvidence.articles
      : Array.isArray(linkedinSource?.articles)
        ? linkedinSource.articles
        : [];

  const githubInput =
    universalPackage?.githubEvidence &&
    typeof universalPackage.githubEvidence === "object"
      ? universalPackage.githubEvidence
      : null;

  const rawXInput = universalPackage?.xEvidence && typeof universalPackage.xEvidence === "object" ? universalPackage.xEvidence : null;
  const xInput = APIFY_SCRAPER_EVIDENCE_PAUSED ? null : rawXInput;
  // Reddit is not part of the active CEB/ECB source contract.
  const redditInput = null;
  const xPostsInput = (Array.isArray(xInput?.posts) ? xInput.posts : Array.isArray(xInput?.recentPosts) ? xInput.recentPosts : []);
  const redditPostsInput = [];
  // Generic multi-platform review contract. Older CEB packages that only
  // expose capterraEvidence remain accepted without relabelling non-Capterra data.
  const usingLegacyCapterraEvidence = !(universalPackage?.reviewEvidence && typeof universalPackage.reviewEvidence === "object");
  const reviewEvidenceInput = !usingLegacyCapterraEvidence
    ? universalPackage.reviewEvidence
    : (universalPackage?.capterraEvidence && typeof universalPackage.capterraEvidence === "object" ? universalPackage.capterraEvidence : {});
  const capterraEvidenceInput = reviewEvidenceInput;
  const capterraProductsInput = Array.isArray(reviewEvidenceInput.products)
    ? reviewEvidenceInput.products.slice(0, 25)
    : [];
  const capterraReviewsInput = Array.isArray(reviewEvidenceInput.reviews)
    ? reviewEvidenceInput.reviews.slice(0, MAX_THIRD_PARTY_REVIEW_RECORDS)
    : [];

  const linkedinPostsInput = selectLinkedInItems(
    postsInput,
    MAX_LINKEDIN_POSTS
  );

  const linkedinArticlesInput = selectLinkedInItems(
    articlesInput,
    MAX_LINKEDIN_ARTICLES
  );

  console.log("ECB_SOURCE_STREAM_INPUT_AUDIT", JSON.stringify({
    apifyScraperPause: {
      paused: APIFY_SCRAPER_EVIDENCE_PAUSED,
      pausedThrough: APIFY_SCRAPERS_PAUSED_THROUGH,
      rawWebsiteScraperSourcesReceived: rawWebsiteScraperInput.length,
      rawLinkedinPostsReceived: Array.isArray(rawLinkedinEvidence?.posts) ? rawLinkedinEvidence.posts.length : Array.isArray(rawLinkedinEvidence?.source?.posts) ? rawLinkedinEvidence.source.posts.length : 0,
      rawXProfileReceived: !!rawXInput,
      rawXPostsReceived: Array.isArray(rawXInput?.posts) ? rawXInput.posts.length : Array.isArray(rawXInput?.recentPosts) ? rawXInput.recentPosts.length : 0
    },
    pcfWebsite: { available: websiteInput.length, selected: websiteSourcesInput.length },
    cebWebsiteScraper: { available: websiteScraperInput.length, selected: websiteScraperSourcesInput.length, maxAllowed: MAX_WEBSITE_SCRAPER_SOURCES },
    githubPCF: { available: !!universalPackage?.githubEvidence, selected: !!universalPackage?.githubEvidence },
    linkedin: { profileAvailable: !!profileInput, postsAvailable: postsInput.length, articlesAvailable: articlesInput.length },
    x: { profileAvailable: !!xInput, postsAvailable: xPostsInput.length },
    thirdPartyReviews: { status: reviewEvidenceInput.status || "unavailable", productsAvailable: capterraProductsInput.length, reviewsAvailable: capterraReviewsInput.length, platformStatuses: reviewEvidenceInput.platformStatuses || {} },
    reddit: { enabled: false, accepted: false }
  }));

  const publicWebSourcesSelected = websiteSourcesInput.filter(source =>
    source?.sourceRole === "external_public_web" ||
    source?.discoveryOrigin === "public_web_search"
  );
  const publicWebSourcesAvailable = websiteInput.filter(source =>
    source?.sourceRole === "external_public_web" ||
    source?.discoveryOrigin === "public_web_search"
  );

  console.log("ECB_PUBLIC_WEB_SOURCE_AUDIT", JSON.stringify({
    available: publicWebSourcesAvailable.length,
    selected: publicWebSourcesSelected.length,
    omittedBySelectionLimit: Math.max(0, publicWebSourcesAvailable.length - publicWebSourcesSelected.length),
    providers: [...new Set(publicWebSourcesSelected.map(source => source.discoveryProvider || source.searchProvider).filter(Boolean))],
    domains: [...new Set(publicWebSourcesSelected.map(source => source.sourceDomain).filter(Boolean))],
    rejectionByDomain: false,
    provenancePreserved: true
  }));

  console.log(
    "ECB_SELECTION_AUDIT",
    JSON.stringify({
      websiteAvailable: websiteInput.length,
      websiteSelected: websiteSourcesInput.length,
      websiteScraperAvailable: websiteScraperInput.length,
      websiteScraperSelected: websiteScraperSourcesInput.length,
      websiteScraperMaxAllowed: MAX_WEBSITE_SCRAPER_SOURCES,
      linkedinPostsAvailable: postsInput.length,
      linkedinPostsSelected: linkedinPostsInput.length,
      linkedinArticlesAvailable: articlesInput.length,
      linkedinArticlesSelected: linkedinArticlesInput.length,
      linkedinProfileSelected: !!profileInput,
      githubSelected: !!githubInput,
      xProfileSelected: !!xInput, xPostsSelected: xPostsInput.length,
      redditProfileSelected: false, redditPostsSelected: 0, redditCollection: "disabled"
    })
  );

  /* -------------------------------------------------------
     3. PRESERVE
  ------------------------------------------------------- */

  let sourceIndex = 1;
  const nextSourceId = () =>
    `SOURCE_${String(sourceIndex++).padStart(2, "0")}`;

  const websiteSources = websiteSourcesInput.map(source => ({
    sourceId: nextSourceId(),
    sourceType: "website",
    evidenceStream: "pcf_website",
    url: getUrl(source),
    title: firstText(source?.title, source?.headline).slice(0, 220) || null,
    date: getDate(source),
    publishedDate: getPublishedDate(source),
    collectedAt: source?.collectedAt || source?.fetchTimestamp || null,
    content: rawEvidenceText(source),
    pageCategory: source?.pageCategory || source?.category || null,
    pageCategories: Array.isArray(source?.pageCategories) ? source.pageCategories : [],
    investigationSections: Array.isArray(source?.investigationSections) ? source.investigationSections : [],
    selectionScore: Number.isFinite(Number(source?.selectionScore)) ? Number(source.selectionScore) : null,
    selectionReason: source?.selectionReason || null,
    collectionPurpose: source?.collectionPurpose || null,
    topicKey: source?.topicKey || null,
    topicLabel: source?.topicLabel || null,
    topicRelevanceScore: Number.isFinite(Number(source?.topicRelevanceScore)) ? Number(source.topicRelevanceScore) : null,
    topicEvidenceStatus: source?.topicEvidenceStatus || null,
    topicEvidenceSignals: Array.isArray(source?.topicEvidenceSignals) ? source.topicEvidenceSignals.slice(0, 8) : [],
    sourceDomain: source?.sourceDomain || (() => { try { return new URL(getUrl(source)).hostname; } catch { return null; } })(),
    sourceIndependence: source?.sourceIndependence || null,
    metadata: source?.metadata ?? null,
    structuredData: source?.structuredData ?? source?.jsonLd ?? null
  }));

  const pcfWebsiteSelection = {
    sources: websiteSources,
    originalChars: websiteSources.reduce((sum, source) => sum + String(source.content || "").length, 0),
    selectedChars: websiteSources.reduce((sum, source) => sum + String(source.content || "").length, 0),
    omittedChars: 0,
    sourcesCapped: 0,
    capApplied: false
  };
  console.log("ECB_PCF_WEBSITE_CHECKLIST_SELECTION_AUDIT", JSON.stringify({
    selectionRule: "Select public website pages by investigation-checklist relevance and category coverage before content compression",
    maxWebsiteSources: MAX_WEBSITE_SOURCES,
    sourceCountLimitRaisedFrom: 50,
    availableSources: websitePageSelection.available,
    selectedSources: websitePageSelection.selected,
    omittedSources: websitePageSelection.omitted,
    categoryCounts: websitePageSelection.categoryCounts,
    originalContentChars: pcfWebsiteSelection.originalChars,
    contentCompressionAtSelectionStage: false,
    sourcesWithContent: websiteSources.filter(source => String(source.content || "").length > 0).length
  }));

  const websiteScraperSources = websiteScraperSourcesInput.map(source => ({
    sourceId: nextSourceId(),
    sourceType: "website_scraper",
    evidenceStream: "ceb_website_scraper",
    url: getUrl(source),
    title: firstText(source?.title, source?.headline, source?.name).slice(0, 220) || null,
    date: getDate(source),
    publishedDate: getPublishedDate(source),
    collectedAt: source?.collectedAt || source?.fetchTimestamp || null,
    pageCategory: source?.pageCategory || source?.category || null,
    collectionPurpose: source?.collectionPurpose || "general_website",
    topicKey: source?.topicKey || null,
    topicLabel: source?.topicLabel || null,
    topicRelevanceScore: Number.isFinite(Number(source?.topicRelevanceScore)) ? Number(source.topicRelevanceScore) : null,
    topicEvidenceStatus: source?.topicEvidenceStatus || null,
    topicEvidenceSignals: Array.isArray(source?.topicEvidenceSignals) ? source.topicEvidenceSignals.slice(0, 8) : [],
    sourceDomain: source?.sourceDomain || null,
    sourceIndependence: source?.sourceIndependence || null,
    content: extractEvidenceText(source, 6000, 60),
    metadata: source?.metadata ?? null,
    structuredData: source?.structuredData ?? source?.jsonLd ?? null
  }));

  console.log("ECB_WEBSITE_SCRAPER_AUDIT", JSON.stringify({
    available: websiteScraperInput.length,
    retained: websiteScraperSources.length,
    topicCollectionStatus: websiteTopicCollectionStatus,
    pages: websiteScraperSources.map(({sourceId, title, url, pageCategory, collectionPurpose, topicKey, topicRelevanceScore, topicEvidenceStatus, content}) => ({
      sourceId, title, url, pageCategory, collectionPurpose, topicKey, topicRelevanceScore, topicEvidenceStatus, contentChars: String(content || "").length
    }))
  }));

  console.log(
    "ECB_WEBSITE_SOURCE_AUDIT",
    websiteSources.map((source, index) => {
      const original = websiteSourcesInput[index];
      return {
        sourceId: source.sourceId,
        title: source.title,
        originalChars: rawEvidenceText(original).length,
        preservedChars: String(source.content || "").length,
        preservedPreview: String(source.content || "").slice(0, 300)
      };
    })
  );

  const profile = profileInput
    ? {
        sourceId: nextSourceId(),
        sourceType: "linkedin_profile",
        profileUrl:
          getUrl(profileInput) ||
          normalizeUrl(
            linkedinSource?.sourceUrl ||
            linkedinEvidence?.sourceUrl ||
            ""
          ) || null,
        name:
          firstText(profileInput?.name).slice(0, 150) || null,
        headline:
          preserveEvidenceExcerpt(profileInput?.headline, 600),
        about:
          preserveEvidenceExcerpt(
            firstText(
              profileInput?.about,
              profileInput?.summary,
              profileInput?.bio
            ),
            2500
          ),
        location:
          firstText(profileInput?.location).slice(0, 120) || null,
        currentCompany:
          firstText(
            typeof profileInput?.currentCompany === "string"
              ? profileInput.currentCompany
              : profileInput?.currentCompany?.name ||
                profileInput?.currentCompany?.companyName
          ).slice(0, 150) || null,
        followersCount:
          profileInput?.followersCount ??
          linkedinEvidence?.followersCount ??
          null,
        connectionsCount:
          profileInput?.connectionsCount ??
          linkedinEvidence?.connectionsCount ??
          null,
        website:
          firstText(profileInput?.website, profileInput?.websiteUrl).slice(0, 500) || null,
        industry:
          firstText(profileInput?.industry).slice(0, 180) || null,
        companySize:
          firstText(profileInput?.companySize, profileInput?.size, profileInput?.employeeRange).slice(0, 120) || null,
        employeeCount: profileInput?.employeeCount ?? null
      }
    : null;

  console.log(
    "ECB_LINKEDIN_PROFILE_AUDIT",
    JSON.stringify(
      profile
        ? {
            sourceId: profile.sourceId,
            name: profile.name,
            headlineChars: String(profile.headline || "").length,
            aboutChars: String(profile.about || "").length,
            headline: profile.headline || null,
            aboutPreview: String(profile.about || "").slice(0, 300),
            profileUrl: profile.profileUrl || null
          }
        : null,
      null,
      2
    )
  );

  const linkedinPosts = linkedinPostsInput.map(item => ({
    sourceId: nextSourceId(),
    sourceType: "linkedin_post",
    id: getId(item),
    url: getUrl(item) || null,
    date: getDate(item),
    title:
      firstText(item?.title, item?.headline).slice(0, 180) || null,
    content:
      extractEvidenceText(item, 6000, 60),
    likes: item?.likes ?? null,
    comments: item?.comments ?? null
  }));

  console.log(
    "ECB_LINKEDIN_POST_SOURCE_AUDIT",
    linkedinPosts.map((post, index) => {
      const original = linkedinPostsInput[index];
      return {
        sourceId: post.sourceId,
        title: post.title,
        originalChars: rawEvidenceText(original).length,
        preservedChars: String(post.content || "").length,
        preservedPreview: String(post.content || "").slice(0, 300)
      };
    })
  );

  const linkedinArticles = linkedinArticlesInput.map(item => ({
    sourceId: nextSourceId(),
    sourceType: "linkedin_article",
    id: getId(item),
    url: getUrl(item) || null,
    date: getDate(item),
    title:
      firstText(item?.title, item?.headline).slice(0, 200) || null,
    content:
      extractEvidenceText(item, 6000, 60),
    likes: item?.likes ?? null,
    comments: item?.comments ?? null
  }));

  console.log(
    "ECB_LINKEDIN_ARTICLE_SOURCE_AUDIT",
    linkedinArticles.map((article, index) => {
      const original = linkedinArticlesInput[index];
      return {
        sourceId: article.sourceId,
        title: article.title,
        originalChars: rawEvidenceText(original).length,
        preservedChars: String(article.content || "").length,
        preservedPreview: String(article.content || "").slice(0, 300)
      };
    })
  );

  const githubEvidence = githubInput
    ? buildGithubEvidence(githubInput)
    : null;

  if (githubEvidence) {
    githubEvidence.sourceId = nextSourceId();
  }

  const buildSocialProfile = (input, platform) => input ? ({
    sourceId: nextSourceId(),
    sourceType: `${platform}_profile`,
    platform,
    name: firstText(input?.profile?.name, input?.name, input?.profile?.username, input?.username).slice(0, 150) || null,
    headline: preserveEvidenceExcerpt(firstText(input?.profile?.headline, input?.profile?.description, input?.description), 500),
    about: preserveEvidenceExcerpt(firstText(input?.profile?.about, input?.profile?.bio, input?.description), 1800),
    profileUrl: getUrl(input?.profile || input) || getUrl(input) || null,
    url: getUrl(input?.profile || input) || getUrl(input) || null
  }) : null;
  const xProfile = buildSocialProfile(xInput, "x");
  const redditProfile = buildSocialProfile(redditInput, "reddit");
  const buildSocialPosts = (items, platform) => items.map(item => ({
    sourceId: nextSourceId(),
    sourceType: `${platform}_post`,
    id: getId(item),
    url: getUrl(item),
    date: getDate(item) || item?.createdAt || item?.created_at || null,
    title: firstText(item?.title, item?.headline, item?.text).slice(0, 180) || null,
    content: extractEvidenceText(item, 5000, 50),
    platform
  })).filter(item => item.url || item.content);
  const xPosts = buildSocialPosts(xPostsInput, "x");
  const redditPosts = buildSocialPosts(redditPostsInput, "reddit");

  /* -------------------------------------------------------
     THIRD-PARTY REVIEWS — CANONICAL SOURCE ID NORMALIZATION
     CEB sends provider-native identifiers and platform tags. ECB owns the
     canonical SOURCE_XX registry used by Loop 7 and report citations.
     Individual review source URLs are required; listing-only items are not
     promoted to review evidence except Google Play records with a review ID.
  ------------------------------------------------------- */
  const capterraAliasMap = new Map();
  const registerCapterraAlias = (alias, sourceId) => {
    const key = cleanText(alias).toLowerCase();
    if (key && /^SOURCE_\d{2,3}$/.test(String(sourceId || ""))) capterraAliasMap.set(key, sourceId);
  };
  const allowedReviewPlatforms = new Set(["capterra", "trustpilot", "g2", "google_play", "apple_app_store", "clutch", "bbb"]);
  const platformOfReview = item => {
    const raw = firstText(item?.platform, item?.source, item?.originalSite, item?.reviewSource).toLowerCase().replace(/[^a-z0-9]+/g, "_");
    if (/^google_?play$/.test(raw)) return "google_play";
    if (/^(app_store|apple_app_store|apple)$/.test(raw)) return "apple_app_store";
    if (raw === "bbb") return "bbb";
    return allowedReviewPlatforms.has(raw) ? raw : (usingLegacyCapterraEvidence ? "capterra" : "");
  };

  const capterraProducts = capterraProductsInput.map(product => {
    const platform = platformOfReview(product);
    if (!allowedReviewPlatforms.has(platform)) return null;
    const productName = firstText(product?.productName, product?.name, product?.title, product?.productTitle).slice(0, 180) || `${platform} company/product`;
    const productUrl = normalizeUrl(firstText(product?.productUrl, product?.url, product?.canonicalUrl));
    if (!productUrl) return null;
    const vendorName = firstText(product?.vendorName, product?.vendor, product?.companyName).slice(0, 140) || null;
    const averageRating = product?.averageRating ?? product?.ratingAverage ?? product?.rating ?? product?.overallRating ?? null;
    const aggregateReviewCount = product?.reviewCount ?? product?.reviewsCount ?? product?.numberOfReviews ?? product?.totalReviews ?? product?.ratingsCount ?? null;
    const description = firstText(product?.description, product?.summary, product?.overview).slice(0, 1600) || null;
    const content = [
      `Platform: ${platform}`,
      `Product/company: ${productName}`,
      vendorName ? `Vendor: ${vendorName}` : "",
      averageRating != null ? `${platform} aggregate rating: ${averageRating}` : "",
      aggregateReviewCount != null ? `${platform} aggregate review count: ${aggregateReviewCount}` : "",
      description ? `Description: ${description}` : ""
    ].filter(Boolean).join("\n");
    const sourceId = nextSourceId();
    const sourceType = `${platform}_product_summary`;
    const evidenceStream = `${platform}_reviews`;
    const productId = firstText(product?.productId, product?.product_id, product?.id, product?.sourceId);
    registerCapterraAlias(product?.sourceId, sourceId);
    registerCapterraAlias(productId, sourceId);
    if (productId) registerCapterraAlias(`${platform}:${productId}`, sourceId);
    return { sourceId, platform, sourceType, evidenceStream, productName, vendorName,
      title: `${productName} — ${platform.replace(/_/g, " ")} summary`, url: productUrl,
      publishedDate: null, collectedAt: product?.collectedAt || reviewEvidenceInput?.collectedAt || null,
      averageRating, aggregateReviewCount, identityStatus: product?.identityStatus || null, content };
  }).filter(Boolean);

  const capterraReviewRecords = capterraReviewsInput.map(review => {
    const platform = platformOfReview(review);
    if (!allowedReviewPlatforms.has(platform)) return null;
    const reviewUrl = normalizeUrl(firstText(review?.reviewUrl, review?.review_url, review?.permalink, review?.permalinkUrl, review?.url, review?.canonicalUrl));
    const reviewId = firstText(review?.reviewId, review?.review_id, review?.id, review?._id);
    const isGooglePlayListingFallback = platform === "google_play" && !!reviewId && !!reviewUrl;
    // A provider listing page alone is not an individual-review citation.
    const hasReviewPermalink = !!reviewUrl && (
      /#review[-/]/i.test(reviewUrl) ||
      /\/(?:reviews?|review)\/[^/?#]+(?:[/?#]|$)/i.test(reviewUrl) ||
      review?.traceabilityStatus === "actor_dataset_item_with_review_permalink" ||
      isGooglePlayListingFallback
    );
    if (!hasReviewPermalink) return null;

    const matchingProduct = capterraProductsInput.find(product => platformOfReview(product) === platform);
    const productName = firstText(review?.productName, review?.appName, review?.businessName, matchingProduct?.productName, matchingProduct?.name).slice(0, 180) || null;
    const reviewerName = firstText(review?.reviewerName, review?.authorName, review?.reviewer, review?.author, review?.userName, review?.user?.name).slice(0, 160) || null;
    const genericReviewTitle = `${platform.replace(/_/g, " ")} customer review`;
    const reviewTitle = firstText(review?.title, review?.reviewTitle, review?.headline, review?.summary).slice(0, 220) || genericReviewTitle;
    const publishedDate = firstText(review?.publishedAt, review?.publishedDate, review?.datePublished, review?.reviewDate, review?.date, review?.createdAt) || null;
    const reviewBody = firstText(review?.reviewText, typeof review?.review === "string" ? review.review : "", review?.review?.text, review?.review?.content, review?.text, review?.content, review?.description, review?.body, review?.feedback, review?.comment, review?.summary);
    const pros = firstText(review?.pros, review?.positive, review?.positiveExperience, review?.whatTheyLike);
    const cons = firstText(review?.cons, review?.negative, review?.negativeExperience, review?.whatTheyDislike);
    const advice = firstText(review?.adviceToOthers, review?.advice, review?.recommendations);
    const reviewContent = [reviewBody, pros ? `Pros: ${pros}` : "", cons ? `Cons: ${cons}` : "", advice ? `Advice to others: ${advice}` : ""].filter(Boolean).join("\n");
    const rating = review?.rating ?? review?.overallRating ?? review?.overall_rating ?? review?.stars ?? review?.ratingValue ?? null;
    const originalSite = firstText(review?.originalSite, review?.reviewSourcePlatform, platform).slice(0, 80) || null;
    const reviewSource = firstText(review?.reviewSource, review?.sourceLabel, platform).slice(0, 100) || null;
    const collectedAt = review?.collectedAt || review?.scrapedAt || reviewEvidenceInput?.collectedAt || null;
    const displayReviewTitle = reviewerName ? `${reviewerName} — ${reviewTitle}`.slice(0, 260) : reviewTitle;
    const sourceId = nextSourceId();
    const sourceType = `${platform}_review`;
    const evidenceStream = `${platform}_reviews`;
    registerCapterraAlias(review?.sourceId, sourceId);
    if (reviewId) {
      registerCapterraAlias(reviewId, sourceId);
      registerCapterraAlias(`${platform}:${reviewId}`, sourceId);
    }
    return { sourceId, platform, sourceType, evidenceStream, productName, reviewerName,
      reviewId: reviewId || null, title: displayReviewTitle, url: reviewUrl,
      date: publishedDate, publishedDate, collectedAt, rating, originalSite, reviewSource,
      traceabilityStatus: isGooglePlayListingFallback ? "provider_review_id_plus_app_listing" : "individual_review_permalink",
      content: preserveEvidenceExcerpt(reviewContent || reviewTitle, MAX_CAPTERRA_REVIEW_CONTENT_CHARS) };
  }).filter(Boolean);

  const capterraInternalSourceAliases = [...capterraAliasMap.entries()].map(([alias, sourceId]) => ({ alias, sourceId }));
  const capterraOnlyProducts = capterraProducts.filter(item => item.platform === "capterra");
  const capterraOnlyReviews = capterraReviewRecords.filter(item => item.platform === "capterra");
  console.log("ECB_THIRD_PARTY_REVIEW_NORMALIZATION_AUDIT", JSON.stringify({
    inputProductRows: capterraProductsInput.length, canonicalProductSources: capterraProducts.length,
    inputReviewRows: capterraReviewsInput.length, canonicalReviewSources: capterraReviewRecords.length,
    platforms: [...new Set(capterraReviewRecords.map(item => item.platform))],
    reviewsWithReviewerName: capterraReviewRecords.filter(item => !!item.reviewerName).length,
    reviewsWithPublishedDate: capterraReviewRecords.filter(item => !!item.publishedDate).length,
    reviewsWithPermalink: capterraReviewRecords.filter(item => !!item.url).length,
    canonicalIdsOnly: [...capterraProducts, ...capterraReviewRecords].every(item => /^SOURCE_\d{2,3}$/.test(item.sourceId)),
    rawActorIdsExposedToModel: false
  }));

  console.log(
    "ECB_GITHUB_SOURCE_AUDIT",
    JSON.stringify(
      githubEvidence
        ? {
            sourceId: githubEvidence.sourceId,
            title: githubEvidence.title,
            originalChars: rawEvidenceText(githubInput).length,
            preservedChars: String(githubEvidence.content || "").length,
            descriptionChars: String(githubEvidence.description || "").length,
            preservedPreview: String(githubEvidence.content || "").slice(0, 300),
            descriptionPreview: String(githubEvidence.description || "").slice(0, 300),
            url: githubEvidence.url || null
          }
        : null,
      null,
      2
    )
  );

  const rawSignals =
    universalPackage?.signalSignals &&
    typeof universalPackage.signalSignals === "object"
      ? universalPackage.signalSignals
      : universalPackage?.geminiSignals &&
        typeof universalPackage.geminiSignals === "object"
        ? universalPackage.geminiSignals
        : universalPackage?.signalMaster &&
          typeof universalPackage.signalMaster === "object"
          ? universalPackage.signalMaster
          : {};

  const signalMaster = reduceSignals(rawSignals);

  /* -------------------------------------------------------
     BEHAVIORAL CLUSTERING
     Compact, evidence-first leads derived directly from the
     retained public evidence. Legacy pre-generated signals remain
     detached from the Loop 7 source payload.
  ------------------------------------------------------- */
  const behavioralClusterRules = [
    { name: "Planning instead of shipping", terms: ["planning", "prepare", "preparing", "research", "framework", "thinking"] },
    { name: "Validation seeking", terms: ["likes", "followers", "views", "attention", "approval", "recognition", "validation"] },
    { name: "Overthinking before action", terms: ["overthinking", "overthink", "hesitation", "uncertain", "indecision", "analysis"] },
    { name: "Identity protection", terms: ["identity", "rejection", "criticism", "failure", "exposure", "self-image"] },
    { name: "Perfectionism", terms: ["perfect", "perfectionism", "refine", "refining", "polish", "optimize", "optimizing", "restart", "restarting"] },
    { name: "Avoidance loops", terms: ["avoid", "avoidance", "procrastination", "procrastinate", "delay", "postpone", "stuck", "self-sabotage"] }
  ];

  const retainedEvidenceUnits = [
    ...websiteSources,
    ...websiteScraperSources,
    ...linkedinPosts,
    ...linkedinArticles,
    ...(githubEvidence ? [githubEvidence] : []),
    ...(xProfile ? [xProfile] : []), ...xPosts,
    ...(redditProfile ? [redditProfile] : []), ...redditPosts
  ];

  const behavioralClusters = behavioralClusterRules
    .map(rule => {
      const matches = [];
      for (const source of retainedEvidenceUnits) {
        const text = rawEvidenceText(source).toLowerCase();
        const matchedTerms = rule.terms.filter(term => {
          const escaped = String(term).replace(/[.*+?^${}()|[\\]\\]/g, "\\$&");
          return new RegExp(`\\b${escaped}\\b`, "i").test(text);
        });
        if (matchedTerms.length) {
          matches.push({
            sourceId: source.sourceId || null,
            url: getUrl(source),
            matchedTerms: matchedTerms.slice(0, 4)
          });
        }
      }

      const matchCount = matches.reduce((sum, item) => sum + item.matchedTerms.length, 0);
      if (!matchCount) return null;

      const sourceCount = matches.length;
      const coverage = sourceCount / Math.max(1, retainedEvidenceUnits.length);
      const confidence = Math.min(0.96, 0.68 + Math.min(0.18, coverage * 0.30) + Math.min(0.10, matchCount / 70));

      return {
        cluster: rule.name,
        matchCount,
        sourceCount,
        confidence: Number(confidence.toFixed(2)),
        evidence: matches.slice(0, 8)
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.matchCount - a.matchCount);

  const datedEvidenceCount = retainedEvidenceUnits.filter(source =>
    !!getDate(source)
  ).length;

  const primaryWebsiteHost = (() => {
    try {
      return new URL(universalPackage?.primarySource || "").hostname.replace(/^www\./i, "").toLowerCase();
    } catch {
      return "";
    }
  })();
  const sourceDomainOf = source => {
    try {
      return new URL(getUrl(source) || "").hostname.replace(/^www\./i, "").toLowerCase();
    } catch {
      return "";
    }
  };
  const distinctSourceDomains = new Set(retainedEvidenceUnits.map(sourceDomainOf).filter(Boolean));
  const distinctNonPrimaryDomains = new Set(
    [...distinctSourceDomains].filter(domain => primaryWebsiteHost && domain !== primaryWebsiteHost && !domain.endsWith(`.${primaryWebsiteHost}`))
  );
  const reviewedWebsiteCategories = new Set(websiteSources.flatMap(source =>
    Array.isArray(source.pageCategories) && source.pageCategories.length
      ? source.pageCategories
      : [source.pageCategory || "general_company_information"]
  ));
  const datedEvidenceRatio = retainedEvidenceUnits.length
    ? datedEvidenceCount / retainedEvidenceUnits.length
    : 0;

  // This is a coverage diagnostic only, not the final Loop 7 report score.
  // Same-domain pages add topical coverage, not independent corroboration.
  const observedEvidenceScore = Math.min(100, Math.round(
    Math.min(25, reviewedWebsiteCategories.size * 2.5) +
    Math.min(25, distinctNonPrimaryDomains.size * 6) +
    Math.min(20, datedEvidenceRatio * 20) +
    Math.min(15, Math.min(5, retainedEvidenceUnits.length) * 3) +
    Math.min(15, Math.min(5, behavioralClusters.length) * 3)
  ));

  const interpretationConfidence = Number(
    Math.min(0.92, Math.max(0.45,
      behavioralClusters.length
        ? behavioralClusters.reduce((sum, item) => sum + item.confidence, 0) / behavioralClusters.length
        : 0.45
    )).toFixed(2)
  );

  const evidenceConfidence = {
    score: observedEvidenceScore,
    label: observedEvidenceScore >= 80 ? "high" : observedEvidenceScore >= 55 ? "medium" : "low",
    observedFactsConfidence: Number((observedEvidenceScore / 100).toFixed(2)),
    behavioralInterpretationConfidence: interpretationConfidence,
    basis: [
      "website investigation-category coverage",
      "distinct non-primary source domains (not automatic proof of independence)",
      "dated evidence proportion",
      "retained evidence-stream breadth",
      "signal-family coverage"
    ],
    diagnosticOnly: true,
    distinctSourceDomains: distinctSourceDomains.size,
    distinctNonPrimaryDomains: distinctNonPrimaryDomains.size,
    reviewedWebsiteCategories: [...reviewedWebsiteCategories],
    datedEvidenceCount,
    totalRetainedEvidenceUnits: retainedEvidenceUnits.length,
    datedEvidenceRatio: Number(datedEvidenceRatio.toFixed(3)),
    independenceMustBeAssessedFromSourceOwnership: true
  };

  console.log(
    "ECB_SIGNAL_REDUCTION_AUDIT",
    JSON.stringify(
      {
        rawSignalKeys: Object.keys(rawSignals || {}),
        reducedSignalKeys: Object.keys(signalMaster || {}),
        rawSignalsChars: JSON.stringify(rawSignals || {}).length,
        reducedSignalsChars: JSON.stringify(signalMaster || {}).length,
        rawDeepSignalFamilyCount:
          rawSignals?.deepSignalFamilies && typeof rawSignals.deepSignalFamilies === "object"
            ? Object.keys(rawSignals.deepSignalFamilies).length
            : 0,
        reducedDeepSignalFamilyCount:
          signalMaster?.deepSignalFamilies && typeof signalMaster.deepSignalFamilies === "object"
            ? Object.keys(signalMaster.deepSignalFamilies).length
            : 0,
        deepSignalCount: rawSignals?.deepSignalCount ?? null,
        deepSignalFamilyCount: rawSignals?.deepSignalFamilyCount ?? null
      },
      null,
      2
    )
  );

  /* -------------------------------------------------------
     SOURCE REGISTRY — canonical identity/traceability
  ------------------------------------------------------- */

  const sourceRegistry = [];

  for (const source of [...websiteSources, ...websiteScraperSources]) {
    sourceRegistry.push({
      sourceId: source.sourceId,
      sourceType: source.sourceType,
      evidenceStream: source.evidenceStream || (source.sourceType === "website_scraper" ? "ceb_website_scraper" : "pcf_website"),
      title: source.title || "Website source",
      url: source.url,
      date: source.date || null,
      publishedDate: source.publishedDate || getPublishedDate(source) || null,
      collectedAt: source.collectedAt || source.fetchTimestamp || null,
      pageCategory: source.pageCategory || null,
      pageCategories: Array.isArray(source.pageCategories) ? source.pageCategories : [],
      investigationSections: Array.isArray(source.investigationSections) ? source.investigationSections : [],
      selectionScore: source.selectionScore ?? null,
      selectionReason: source.selectionReason || null,
      collectionPurpose: source.collectionPurpose || null,
      topicKey: source.topicKey || null,
      topicLabel: source.topicLabel || null,
      topicRelevanceScore: source.topicRelevanceScore ?? null,
      topicEvidenceStatus: source.topicEvidenceStatus || null,
      topicEvidenceSignals: Array.isArray(source.topicEvidenceSignals) ? source.topicEvidenceSignals.slice(0, 8) : [],
      sourceDomain: source.sourceDomain || null,
      sourceIndependence: source.sourceIndependence || null,
      // Preserve public-web discovery provenance through ECB. Domain is
      // descriptive metadata only; it is never a rejection criterion.
      sourceRole: source.sourceRole || null,
      discoveryOrigin: source.discoveryOrigin || null,
      discoveryProvider: source.discoveryProvider || source.searchProvider || null,
      discoveryQuery: source.discoveryQuery || source.searchQuery || null,
      discoveryUrl: source.discoveryUrl || source.searchResultUrl || null,
      independenceStatus: source.independenceStatus || null,
      duplicateCheck: source.duplicateCheck || null
    });
  }

  if (profile) {
    sourceRegistry.push({
      sourceId: profile.sourceId,
      sourceType: profile.sourceType,
      sourceRole: "supporting_public_source",
      title: profile.name || "LinkedIn Profile",
      url: profile.profileUrl,
      date: null,
      publishedDate: null,
      collectedAt: null
    });
  }

  for (const post of linkedinPosts) {
    sourceRegistry.push({
      sourceId: post.sourceId,
      sourceType: post.sourceType,
      sourceRole: "supporting_public_source",
      title: post.title || "LinkedIn Post",
      url: post.url,
      date: post.date || null,
      publishedDate: post.publishedDate || getPublishedDate(post) || post.date || null,
      collectedAt: post.collectedAt || null
    });
  }

  for (const article of linkedinArticles) {
    sourceRegistry.push({
      sourceId: article.sourceId,
      sourceType: article.sourceType,
      sourceRole: "supporting_public_source",
      title: article.title || "LinkedIn Article",
      url: article.url,
      date: article.date || null,
      publishedDate: article.publishedDate || getPublishedDate(article) || article.date || null,
      collectedAt: article.collectedAt || null
    });
  }

  if (githubEvidence) {
    sourceRegistry.push({
      sourceId: githubEvidence.sourceId,
      sourceType: "github",
      sourceRole: "supporting_public_source",
      title: githubEvidence.title || githubEvidence.name || "GitHub",
      url: githubEvidence.url,
      date: githubEvidence.date || null,
      publishedDate: getPublishedDate(githubEvidence),
      collectedAt: githubEvidence.collectedAt || null
    });
  }

  for (const socialProfile of [xProfile, redditProfile].filter(Boolean)) {
    sourceRegistry.push({ sourceId: socialProfile.sourceId, sourceType: socialProfile.sourceType, sourceRole: "supporting_public_source", title: socialProfile.name || `${socialProfile.platform} profile`, url: socialProfile.profileUrl, date: null, publishedDate: null, collectedAt: null });
  }
  for (const socialPost of [...xPosts, ...redditPosts]) {
    sourceRegistry.push({ sourceId: socialPost.sourceId, sourceType: socialPost.sourceType, sourceRole: "supporting_public_source", title: socialPost.title || `${socialPost.platform} post`, url: socialPost.url, date: socialPost.date || null, publishedDate: socialPost.publishedDate || getPublishedDate(socialPost) || socialPost.date || null, collectedAt: socialPost.collectedAt || null });
  }

  // Capterra records receive the same canonical SOURCE_XX identity as every
  // other evidence stream. Actor-native capterra:UUID values are deliberately
  // excluded from the public source registry and the Loop 7 model payload.
  for (const product of capterraProducts) {
    sourceRegistry.push({
      sourceId: product.sourceId,
      sourceType: product.sourceType,
      sourceRole: "third_party_product_metadata",
      evidenceStream: product.evidenceStream,
      title: product.title,
      url: product.url,
      date: null,
      publishedDate: null,
      collectedAt: product.collectedAt || null,
      productName: product.productName || null,
      vendorName: product.vendorName || null,
      averageRating: product.averageRating ?? null,
      aggregateReviewCount: product.aggregateReviewCount ?? null
    });
  }

  for (const review of capterraReviewRecords) {
    sourceRegistry.push({
      sourceId: review.sourceId,
      sourceType: review.sourceType,
      sourceRole: "third_party_customer_review",
      evidenceStream: review.evidenceStream,
      platform: review.platform,
      reviewId: review.reviewId || null,
      traceabilityStatus: review.traceabilityStatus || null,
      title: review.title,
      url: review.url,
      date: review.date || null,
      publishedDate: review.publishedDate || null,
      collectedAt: review.collectedAt || null,
      productName: review.productName || null,
      reviewerName: review.reviewerName || null,
      rating: review.rating ?? null,
      originalSite: review.originalSite || null,
      reviewSource: review.reviewSource || null
    });
  }

  const sourceRegistryIdCounts = new Map();
  for (const source of sourceRegistry) {
    const sourceId = String(source?.sourceId || "").trim().toUpperCase();
    if (!sourceId) continue;
    sourceRegistryIdCounts.set(sourceId, (sourceRegistryIdCounts.get(sourceId) || 0) + 1);
  }
  const invalidCanonicalSourceIds = sourceRegistry.filter(source =>
    !/^SOURCE_\d{2,3}$/.test(String(source?.sourceId || "").trim().toUpperCase())
  ).length;
  const duplicateCanonicalSourceIds = [...sourceRegistryIdCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([sourceId, count]) => ({ sourceId, count }));
  const sourceRegistryIntegrity = {
    totalSources: sourceRegistry.length,
    uniqueCanonicalIds: sourceRegistryIdCounts.size,
    invalidCanonicalSourceIds,
    duplicateCanonicalSourceIds: duplicateCanonicalSourceIds.length,
    valid: invalidCanonicalSourceIds === 0 && duplicateCanonicalSourceIds.length === 0 && sourceRegistry.length === sourceRegistryIdCounts.size
  };

  console.log("ECB_CANONICAL_SOURCE_REGISTRY_AUDIT", JSON.stringify({
    ...sourceRegistryIntegrity,
    thirdPartyProducts: capterraProducts.length,
    thirdPartyReviews: capterraReviewRecords.length,
    reviewsByPlatform: capterraReviewRecords.reduce((counts, review) => { counts[review.platform] = (counts[review.platform] || 0) + 1; return counts; }, {}),
    reviewsWithPermalink: capterraReviewRecords.filter(source => !!source.url).length,
    rawActorIdsInRegistry: sourceRegistry.filter(source => /^(?:capterra|trustpilot|g2|google_play):/i.test(String(source.sourceId || ""))).length,
    sourceRoles: sourceRegistry.reduce((counts, source) => {
      const role = String(source?.sourceRole || "unclassified");
      counts[role] = (counts[role] || 0) + 1;
      return counts;
    }, {})
  }));

  // A duplicate or malformed canonical ID makes citation-to-URL mapping
  // ambiguous. Fail closed rather than risk opening the wrong source in a
  // report. ECB assigns IDs sequentially, so this should be an invariant.
  if (!sourceRegistryIntegrity.valid) {
    console.error("ECB_SOURCE_REGISTRY_INTEGRITY_FAILURE", JSON.stringify({
      invalidCanonicalSourceIds,
      duplicateCanonicalSourceIds
    }));
    return {
      success: false,
      reason: "ECB source registry contains missing, malformed or duplicate canonical source IDs.",
      loop7Package: null,
      compressionStats: {
        originalChars: originalUniversalSize,
        attemptedChars: 0,
        sourceRegistryCount: sourceRegistry.length,
        sourceRegistryIntegrity,
        destructiveCompression: false
      }
    };
  }

  const sourceLinks = [
    ...new Set(
      sourceRegistry
        .map(source => source.url)
        .filter(Boolean)
    )
  ];

  /* -------------------------------------------------------
     4 + 5. BUILD LOOP7 PACKAGE

     Keep both the historical nested sourceRegistry and a top-level
     sourceRegistry because chat.js reads loop7Package.sourceRegistry.
     This is additive compatibility; no existing field is renamed.
  ------------------------------------------------------- */

  const buildLoop7Package = () => ({
    packageType: "Loop7EvidencePackage",
    version: PACKAGE_VERSION,

    profileLink:
      normalizeUrl(
        universalPackage?.primarySource ||
        universalPackage?.profileLink ||
        profile?.profileUrl ||
        linkedinSource?.sourceUrl ||
        ""
      ) || null,

    // Server-only alias map used to repair legacy Actor-native citations in
    // the generated report. chat.js removes this field before model dispatch.
    internalSourceAliases: capterraInternalSourceAliases,
    sourceRegistry,

    evidenceUniverse: {
      sourceLinks,
      sourceRegistry,

      websiteSources,
      websiteScraperSources,
      websiteTopicCollectionStatus,

      linkedinProfile: profile,

      linkedinPosts,

      linkedinArticles,

      githubEvidence,
      xProfile,
      xPosts,
      redditProfile,
      redditPosts,
      thirdPartyProducts: capterraProducts,
      thirdPartyReviews: capterraReviewRecords,
      thirdPartyReviewEvidenceStatus: {
        status: reviewEvidenceInput.status || (capterraReviewRecords.length ? "collected" : "unavailable"),
        reason: reviewEvidenceInput.reason || null,
        platformStatuses: reviewEvidenceInput.platformStatuses || {},
        employeeReviewStatus: reviewEvidenceInput.employeeReviewStatus || { status: "not_supported_by_selected_actor", sources: ["Glassdoor", "AmbitionBox"] },
        productCount: capterraProducts.length,
        inputReviewCount: capterraReviewsInput.length,
        retainedReviewCount: capterraReviewRecords.length
      },
      capterraProducts: capterraOnlyProducts,
      capterraReviews: capterraOnlyReviews,
      capterraEvidenceStatus: {
        status: reviewEvidenceInput.platformStatuses?.capterra?.status || (capterraOnlyReviews.length ? "collected" : "not_applicable"),
        reason: reviewEvidenceInput.platformStatuses?.capterra?.reason || null,
        productCount: capterraOnlyProducts.length,
        retainedReviewCount: capterraOnlyReviews.length
      },

      signalMaster,
      behavioralClusters,
      evidenceConfidence,
      crossEvidenceIntelligence:
        universalPackage?.crossEvidenceIntelligence || null
    },

    behavioralClusters,
    evidenceConfidence,
    crossEvidenceIntelligence:
      universalPackage?.crossEvidenceIntelligence || null,

    evidenceCoverage: {
      websiteSourcesRetained: websiteSources.length,
      pcfWebsiteSourcesRetained: websiteSources.length,
      pcfWebsitePagesAvailable: websitePageSelection.available,
      pcfWebsitePagesOmitted: websitePageSelection.omitted,
      pcfWebsitePageCategoryCounts: websitePageSelection.categoryCounts,
      websiteScraperSourcesRetained: websiteScraperSources.length,
      cebWebsiteScraperSourcesRetained: websiteScraperSources.length,
      linkedinProfileRetained: profile ? 1 : 0,
      linkedinPostsRetained: linkedinPosts.length,
      linkedinArticlesRetained: linkedinArticles.length,
      githubSourcesRetained: githubEvidence ? 1 : 0,
      xProfileRetained: xProfile ? 1 : 0,
      xPostsRetained: xPosts.length,
      redditProfileRetained: redditProfile ? 1 : 0,
      redditPostsRetained: redditPosts.length,
      capterraProductsRetained: capterraProducts.length,
      capterraReviewsInput: capterraReviewsInput.length,
      capterraReviewsRetained: capterraReviewRecords.length,
      capterraReviewsWithReviewerName: capterraReviewRecords.filter(item => !!item.reviewerName).length,
      capterraReviewsWithPublishedDate: capterraReviewRecords.filter(item => !!item.publishedDate).length,
      capterraReviewsWithPermalink: capterraReviewRecords.filter(item => !!item.url).length,
      additionalEvidenceItemsRetained: (githubEvidence ? 1 : 0) + (xProfile ? 1 : 0) + xPosts.length + (redditProfile ? 1 : 0) + redditPosts.length + capterraProducts.length + capterraReviewRecords.length,
      linkedInPostLimitApplied: MAX_LINKEDIN_POSTS,
      xPostLimitApplied: MAX_X_POSTS,
      redditPostLimitApplied: MAX_REDDIT_POSTS,
      urlsRetained: sourceLinks.length,
      evidenceSourcesRetained: sourceRegistry.length
    }
  });

  let finalPackage = buildLoop7Package();

  /* -------------------------------------------------------
     6. BUDGET CHECK

     The package is constructed with explicit section budgets instead
     of compressing a huge object recursively. If a package is still
     over budget, reduce evidence with source-position-balanced verbatim
     excerpts. Never rewrite evidence or silently discard caveats. If the
     minimum preservation budgets still cannot fit, fail closed.
  ------------------------------------------------------- */

  const packageSize = pkg => JSON.stringify(pkg).length;

  const rebuildAtBudget = (contentBudget, profileBudget, signalBudget) => {
    const budgetFor = key => {
      if (contentBudget && typeof contentBudget === "object") {
        const value = Number(contentBudget[key]);
        return Number.isFinite(value) && value > 0 ? Math.floor(value) : 1200;
      }
      const value = Number(contentBudget);
      return Number.isFinite(value) && value > 0 ? Math.floor(value) : 1200;
    };
    /*
     * Final ECB output stays evidence-first:
     * sourceRegistry remains the canonical locator layer.
     * Loop 7 chat.js rehydrates evidence content from the upstream
     * Universal Package using these canonical URLs.
     *
     * Therefore the ECB transport package carries source-backed evidence,
     * canonical metadata, and (when available) optional signal intelligence.
     */
    const compactSourceRegistry = sourceRegistry.map(source => ({
      sourceId: source.sourceId,
      sourceType: source.sourceType,
      evidenceStream: source.evidenceStream || (source.sourceType === "website_scraper" ? "ceb_website_scraper" : "pcf_website"),
      title: firstText(source.title).slice(0, 180) || null,
      url: source.url || null,
      date: source.date || null,
      publishedDate: source.publishedDate || null,
      collectedAt: source.collectedAt || null,
      productName: source.productName || null,
      vendorName: source.vendorName || null,
      reviewerName: source.reviewerName || null,
      reviewId: source.reviewId || null,
      traceabilityStatus: source.traceabilityStatus || (source.url ? "direct_url" : (source.reviewId ? "platform_id_without_permalink" : "no_direct_url")),
      platform: source.platform || null,
      rating: source.rating ?? null,
      averageRating: source.averageRating ?? null,
      aggregateReviewCount: source.aggregateReviewCount ?? null,
      originalSite: source.originalSite || null,
      reviewSource: source.reviewSource || null,
      pageCategory: source.pageCategory || null,
      pageCategories: Array.isArray(source.pageCategories) ? source.pageCategories : [],
      investigationSections: Array.isArray(source.investigationSections) ? source.investigationSections : [],
      selectionScore: source.selectionScore ?? null,
      selectionReason: source.selectionReason || null,
      collectionPurpose: source.collectionPurpose || null,
      topicKey: source.topicKey || null,
      topicLabel: source.topicLabel || null,
      topicRelevanceScore: source.topicRelevanceScore ?? null,
      topicEvidenceStatus: source.topicEvidenceStatus || null,
      topicEvidenceSignals: Array.isArray(source.topicEvidenceSignals) ? source.topicEvidenceSignals.slice(0, 8) : [],
      sourceDomain: source.sourceDomain || null,
      sourceIndependence: source.sourceIndependence || null,
      sourceRole: source.sourceRole || null,
      discoveryOrigin: source.discoveryOrigin || null,
      discoveryProvider: source.discoveryProvider || null,
      discoveryQuery: source.discoveryQuery || null,
      discoveryUrl: source.discoveryUrl || null,
      independenceStatus: source.independenceStatus || null,
      duplicateCheck: source.duplicateCheck || null
    }));

    const website = websiteSources.map((source, index) => {
      const originalContent = String(source.content || "");
      const pageKey = source.sourceId || getUrl(source) || `website-page-${index}`;
      const pageBudget = websitePageBudgets.budgets.get(pageKey) ?? originalContent.length;
      const selectedContent = pageBudget >= originalContent.length
        ? originalContent
        : compressWebsitePageToBudget(originalContent, pageBudget);
      return {
        sourceId: source.sourceId,
        sourceType: source.sourceType,
        url: getUrl(source),
        title: firstText(source.title, source.headline).slice(0, 220) || null,
        date: getDate(source),
        content: selectedContent,
        originalContentChars: originalContent.length,
        selectedContentChars: selectedContent.length,
        contentCompressionApplied: selectedContent.length < originalContent.length,
        evidenceStream: source.evidenceStream || "pcf_website",
        pageCategory: source.pageCategory || null,
        pageCategories: Array.isArray(source.pageCategories) ? source.pageCategories : [],
        investigationSections: Array.isArray(source.investigationSections) ? source.investigationSections : [],
        selectionScore: source.selectionScore ?? null,
        selectionReason: source.selectionReason || null,
        collectionPurpose: source.collectionPurpose || null,
        topicKey: source.topicKey || null,
        topicLabel: source.topicLabel || null,
        topicRelevanceScore: source.topicRelevanceScore ?? null,
        topicEvidenceStatus: source.topicEvidenceStatus || null,
        topicEvidenceSignals: Array.isArray(source.topicEvidenceSignals) ? source.topicEvidenceSignals.slice(0, 8) : [],
        sourceDomain: source.sourceDomain || null,
        sourceIndependence: source.sourceIndependence || null,
        sourceRole: source.sourceRole || null,
        discoveryOrigin: source.discoveryOrigin || null,
        discoveryProvider: source.discoveryProvider || source.searchProvider || null,
        discoveryQuery: source.discoveryQuery || source.searchQuery || null,
        discoveryUrl: source.discoveryUrl || source.searchResultUrl || null,
        independenceStatus: source.independenceStatus || null,
        duplicateCheck: source.duplicateCheck || null,
        metadata: source.metadata ?? null,
        structuredData: source.structuredData ?? null
      };
    });

const websiteScraper = websiteScraperSources.map(source => ({
  sourceId: source.sourceId,
  sourceType: source.sourceType,
  evidenceStream: source.evidenceStream || "ceb_website_scraper",
  url: getUrl(source),
  title: firstText(source.title, source.headline).slice(0, 220) || null,
  date: getDate(source),
  pageCategory: source.pageCategory || null,
  collectionPurpose: source.collectionPurpose || "general_website",
  topicKey: source.topicKey || null,
  topicLabel: source.topicLabel || null,
  topicRelevanceScore: Number.isFinite(Number(source.topicRelevanceScore)) ? Number(source.topicRelevanceScore) : null,
  topicEvidenceStatus: source.topicEvidenceStatus || null,
  topicEvidenceSignals: Array.isArray(source.topicEvidenceSignals) ? source.topicEvidenceSignals.slice(0, 8) : [],
  sourceDomain: source.sourceDomain || null,
  sourceIndependence: source.sourceIndependence || null,
  content: extractEvidenceText(source, budgetFor("cebWebsiteScraper"), 60),
  metadata: source.metadata ?? null,
  structuredData: source.structuredData ?? null
}));

const linkedinProfile = profile
  ? {
      sourceId: profile.sourceId,
      sourceType: profile.sourceType,
      profileUrl: profile.profileUrl,
      name: firstText(profile.name).slice(0, 120) || null,
      headline: preserveEvidenceExcerpt(profile.headline, Math.min(500, profileBudget)),
      about: preserveEvidenceExcerpt(profile.about, Math.min(1500, profileBudget)),
      location: firstText(profile.location).slice(0, 80) || null,
      currentCompany: firstText(profile.currentCompany).slice(0, 100) || null
    }
  : null;

const posts = linkedinPosts.map(post => ({
  sourceId: post.sourceId,
  sourceType: post.sourceType,
  url: getUrl(post),
  date: getDate(post),
  title: firstText(post.title, post.headline).slice(0, 100) || null,
  content: extractEvidenceText(post, budgetFor("linkedinPosts"), 60)
}));

const articles = linkedinArticles.map(article => ({
  sourceId: article.sourceId,
  sourceType: article.sourceType,
  url: getUrl(article),
  date: getDate(article),
  title: firstText(article.title, article.headline).slice(0, 100) || null,
  content: extractEvidenceText(article, budgetFor("linkedinArticles"), 60)
}));

const github = githubEvidence
  ? {
      sourceId: githubEvidence.sourceId,
      sourceType: githubEvidence.sourceType,
      name: firstText(githubEvidence.name, githubEvidence.title).slice(0, 120) || null,
      title: firstText(githubEvidence.title, githubEvidence.name).slice(0, 160) || null,
      url: getUrl(githubEvidence),
      date: getDate(githubEvidence),
      description: preserveEvidenceExcerpt(
        firstText(githubEvidence.description, githubEvidence.content),
        Math.min(1000, profileBudget)
      ),
      content: extractEvidenceText(githubEvidence, budgetFor("github"), 60)
    }
  : null;

const buildSocialProfileCompact = (source, platform) => source ? ({
  sourceId: source.sourceId,
  sourceType: source.sourceType || `${platform}_profile`,
  platform,
  name: firstText(source.name, source.username).slice(0, 150) || null,
  headline: preserveEvidenceExcerpt(source.headline, Math.min(500, profileBudget)),
  about: preserveEvidenceExcerpt(source.about, Math.min(900, profileBudget)),
  profileUrl: getUrl(source.profile || source) || getUrl(source),
  url: getUrl(source.profile || source) || getUrl(source)
}) : null;

const xProfileCompact = buildSocialProfileCompact(xProfile, "x");
const redditProfileCompact = buildSocialProfileCompact(redditProfile, "reddit");

const buildSocialPostCompact = (posts, platform, limit) =>
  (Array.isArray(posts) ? posts : []).slice(0, limit).map(post => ({
    sourceId: post.sourceId,
    sourceType: post.sourceType || `${platform}_post`,
    platform,
    id: getId(post),
    url: getUrl(post),
    date: getDate(post),
    title: firstText(post.title, post.headline, post.text).slice(0, 180) || null,
    content: extractEvidenceText(post, budgetFor(platform === "x" ? "xPosts" : "redditPosts"), 50)
  })).filter(post => post.url || post.content);

const xPostsCompact = buildSocialPostCompact(xPosts, "x", MAX_X_POSTS);
const redditPostsCompact = buildSocialPostCompact(redditPosts, "reddit", MAX_REDDIT_POSTS);

const thirdPartyProductsCompact = capterraProducts.map(product => ({
  sourceId: product.sourceId,
  platform: product.platform,
  sourceType: product.sourceType,
  evidenceStream: product.evidenceStream,
  productName: product.productName,
  vendorName: product.vendorName,
  title: product.title,
  url: product.url,
  averageRating: product.averageRating ?? null,
  aggregateReviewCount: product.aggregateReviewCount ?? null,
  collectedAt: product.collectedAt || null,
  content: preserveEvidenceExcerpt(product.content, Math.min(1800, budgetFor("thirdPartyProducts")))
}));

const thirdPartyReviewsCompact = capterraReviewRecords.map(review => ({
  sourceId: review.sourceId,
  platform: review.platform,
  sourceType: review.sourceType,
  evidenceStream: review.evidenceStream,
  productName: review.productName || null,
  reviewId: review.reviewId || null,
  traceabilityStatus: review.traceabilityStatus || null,
  reviewerName: review.reviewerName || null,
  title: review.title,
  url: review.url,
  date: review.publishedDate || null,
  publishedDate: review.publishedDate || null,
  collectedAt: review.collectedAt || null,
  rating: review.rating ?? null,
  originalSite: review.originalSite || null,
  reviewSource: review.reviewSource || null,
  content: preserveEvidenceExcerpt(review.content, budgetFor("thirdPartyReviews"))
}));

const capterraProductsCompact = thirdPartyProductsCompact.filter(item => item.platform === "capterra");
const capterraReviewsCompact = thirdPartyReviewsCompact.filter(item => item.platform === "capterra");

    const signals = {};
    const preserveCompactArrayKeys = new Set([
      "behavioralSignals",
      "contradictions",
      "crossSourceSignals"
    ]);

    for (const [key, value] of Object.entries(signalMaster || {})) {
      if (key === "deepSignalFamilies") {
        signals.deepSignalFamilies = value;
        continue;
      }

      if (key === "identity" && value && typeof value === "object") {
        signals.identity = {};
        for (const [name, identityValue] of Object.entries(value)) {
          const text = meaningfulText(identityValue, signalBudget, 1);
          if (text) signals.identity[name] = text;
        }
        continue;
      }

      if (key === "deepSignalCount" || key === "deepSignalFamilyCount" || key === "signalConfidence") {
        signals[key] = value;
        continue;
      }

      if (Array.isArray(value)) {
        if (!preserveCompactArrayKeys.has(key)) {
          signals[key] = [];
          continue;
        }

        signals[key] = value
          .map(item => {
            const text = signalText(item);
            return text
              ? { signal: meaningfulText(text, signalBudget, 1) }
              : null;
          })
          .filter(Boolean)
          .slice(0, 1);
        continue;
      }

      signals[key] = value;
    }

    const compactSourceLinks = [...new Set(compactSourceRegistry.map(source => source.url).filter(Boolean))];

    const pkg = {
      packageType: "Loop7EvidencePackage",
      version: PACKAGE_VERSION,
      profileLink:
        normalizeUrl(
          universalPackage?.primarySource ||
          universalPackage?.profileLink ||
          profile?.profileUrl ||
          linkedinSource?.sourceUrl ||
          ""
        ) || null,
      // Private server-side alias map; never include it in the model-facing payload.
      internalSourceAliases: capterraInternalSourceAliases,
      sourceRegistry: compactSourceRegistry,
      sourceLinks: compactSourceLinks,
      evidenceUniverse: {
  sourceLinks: compactSourceLinks,
  sourceRegistry: compactSourceRegistry,

  websiteSources: website,
  websiteScraperSources: websiteScraper,
  websiteTopicCollectionStatus,
  linkedinProfile,
  linkedinPosts: posts,
  linkedinArticles: articles,
  githubEvidence: github,
  xProfile: xProfileCompact,
  xPosts: xPostsCompact,
  redditProfile: redditProfileCompact,
  redditPosts: redditPostsCompact,
  thirdPartyProducts: thirdPartyProductsCompact,
  thirdPartyReviews: thirdPartyReviewsCompact,
  thirdPartyReviewEvidenceStatus: {
    status: reviewEvidenceInput.status || (thirdPartyReviewsCompact.length ? "collected" : "unavailable"),
    reason: reviewEvidenceInput.reason || null,
    platformStatuses: reviewEvidenceInput.platformStatuses || {},
    employeeReviewStatus: reviewEvidenceInput.employeeReviewStatus || { status: "not_supported_by_selected_actor", sources: ["Glassdoor", "AmbitionBox"] },
    productCount: thirdPartyProductsCompact.length,
    inputReviewCount: capterraReviewsInput.length,
    retainedReviewCount: thirdPartyReviewsCompact.length
  },
  capterraProducts: capterraProductsCompact,
  capterraReviews: capterraReviewsCompact,
  capterraEvidenceStatus: {
    status: reviewEvidenceInput.platformStatuses?.capterra?.status || (capterraReviewsCompact.length ? "collected" : "not_applicable"),
    reason: reviewEvidenceInput.platformStatuses?.capterra?.reason || null,
    productCount: capterraProductsCompact.length,
    retainedReviewCount: capterraReviewsCompact.length
  },

  signalMaster: signals,
  behavioralClusters,
  evidenceConfidence,
  crossEvidenceIntelligence:
    universalPackage?.crossEvidenceIntelligence || null
      },
      behavioralClusters,
      evidenceConfidence,
      crossEvidenceIntelligence:
        universalPackage?.crossEvidenceIntelligence || null,
      publicWebSearch: universalPackage?.websiteEvidence?.publicWebSearch || universalPackage?.websiteEvidence?.webSearchDiscovery || {},
      evidenceCoverage: {
        websiteSourcesRetained: website.length,
        publicWebSourcesAvailable: publicWebSourcesAvailable.length,
        publicWebSourcesRetained: website.filter(source => source?.sourceRole === "external_public_web" || source?.discoveryOrigin === "public_web_search").length,
        pcfWebsiteSourcesRetained: website.length,
        pcfWebsitePagesAvailable: websitePageSelection.available,
        pcfWebsitePagesOmitted: websitePageSelection.omitted,
        pcfWebsitePageCategoryCounts: websitePageSelection.categoryCounts,
        websiteScraperSourcesRetained: websiteScraper.length,
        cebWebsiteScraperSourcesRetained: websiteScraper.length,
        linkedinProfileRetained: linkedinProfile ? 1 : 0,
        linkedinPostsRetained: posts.length,
        linkedinArticlesRetained: articles.length,
        githubSourcesRetained: github ? 1 : 0,
        xProfileRetained: xProfileCompact ? 1 : 0, xPostsRetained: xPostsCompact.length,
        redditProfileRetained: redditProfileCompact ? 1 : 0, redditPostsRetained: redditPostsCompact.length,
        thirdPartyProductsRetained: thirdPartyProductsCompact.length,
        thirdPartyReviewsInput: capterraReviewsInput.length,
        thirdPartyReviewsRetained: thirdPartyReviewsCompact.length,
        thirdPartyReviewsWithReviewerName: thirdPartyReviewsCompact.filter(item => !!item.reviewerName).length,
        thirdPartyReviewsWithPublishedDate: thirdPartyReviewsCompact.filter(item => !!item.publishedDate).length,
        thirdPartyReviewsWithPermalink: thirdPartyReviewsCompact.filter(item => !!item.url).length,
        reviewsByPlatform: thirdPartyReviewsCompact.reduce((counts, item) => { counts[item.platform] = (counts[item.platform] || 0) + 1; return counts; }, {}),
        additionalEvidenceItemsRetained: (github ? 1 : 0) + (xProfileCompact ? 1 : 0) + xPostsCompact.length + (redditProfileCompact ? 1 : 0) + redditPostsCompact.length + thirdPartyProductsCompact.length + thirdPartyReviewsCompact.length,
        linkedInPostLimitApplied: MAX_LINKEDIN_POSTS,
        xPostLimitApplied: MAX_X_POSTS,
        redditPostLimitApplied: MAX_REDDIT_POSTS,
        urlsRetained: compactSourceLinks.length,
        evidenceSourcesRetained: sourceRegistry.length
      }
    };

    return pkg;
  };

  let finalSize = packageSize(finalPackage);
  const preCompressionPackageSize = finalSize;

  /*
   * v30 budget contract:
   * - Keep all selected PCF page text unchanged when the combined website
   *   content is <= 300,000 characters.
   * - If that combined website content exceeds the budget, preserve balanced
   *   verbatim excerpts from the beginning, middle and end of each selected page.
   * - Non-PCF evidence streams share their existing additional 100,000-char cap.
   * - The complete serialized Loop 7 package must remain <= 1,600,000 chars.
   */
  const evidenceFamilies = {
    cebWebsiteScraper: websiteScraperSources,
    linkedinPosts,
    linkedinArticles,
    github: githubEvidence ? [githubEvidence] : [],
    xPosts,
    thirdPartyProducts: capterraProducts,
    thirdPartyReviews: capterraReviewRecords
  };
  const familyTextChars = Object.fromEntries(Object.entries(evidenceFamilies).map(([key, items]) => [
    key,
    items.reduce((sum, item) => sum + rawEvidenceText(item).length, 0)
  ]));
  const profileAndGithubDescriptionChars =
    String(profile?.headline || "").length + String(profile?.about || "").length +
    String(xProfile?.headline || "").length + String(xProfile?.about || "").length +
    String(githubEvidence?.description || "").length;
  const totalAdditionalEvidenceTextChars =
    Object.values(familyTextChars).reduce((sum, count) => sum + count, 0) + profileAndGithubDescriptionChars;

  const makeAdditionalFamilyBudgets = scale => Object.fromEntries(Object.entries(evidenceFamilies).map(([key, items]) => {
    const totalChars = familyTextChars[key] || 0;
    if (!items.length || !totalChars) return [key, 240];
    const familyBudget = Math.floor(totalChars * scale);
    // Keep a minimally useful verbatim excerpt per retained evidence record.
    // If metadata plus these excerpts cannot fit, the final guard fails closed.
    return [key, Math.max(240, Math.floor(familyBudget / items.length))];
  }));

  const dynamicTargetChars = MAX_TOTAL_PACKAGE_CHARS;
  const websitePageBudgets = allocateWebsitePageBudgets(websiteSources, MAX_PCF_WEBSITE_CONTENT_CHARS);
  const pcfWebsiteOriginalChars = websitePageBudgets.originalChars;
  const websiteContentScale = pcfWebsiteOriginalChars > 0
    ? websitePageBudgets.allocatedChars / pcfWebsiteOriginalChars
    : 1;
  const additionalBudgetScale = totalAdditionalEvidenceTextChars > 0
    ? Math.min(1, MAX_ADDITIONAL_PLATFORM_CONTENT_CHARS / totalAdditionalEvidenceTextChars)
    : 1;
  const needsAdditionalBudgeting = totalAdditionalEvidenceTextChars > MAX_ADDITIONAL_PLATFORM_CONTENT_CHARS;

  if (finalSize > MAX_TOTAL_PACKAGE_CHARS || needsAdditionalBudgeting || websiteContentScale < 0.999) {
    let scale = additionalBudgetScale;
    finalPackage = rebuildAtBudget(makeAdditionalFamilyBudgets(scale), Math.max(600, Math.floor(2200 * scale)), 0);
    finalSize = packageSize(finalPackage);

    // If package metadata/registries push the serialized package over 1.6M,
    // reduce only the non-PCF evidence families. The selected PCF page budgets
    // remain fixed so source content is not repeatedly re-compressed.
    for (let attempt = 0; finalSize > MAX_TOTAL_PACKAGE_CHARS && attempt < 8; attempt += 1) {
      scale *= 0.72;
      finalPackage = rebuildAtBudget(makeAdditionalFamilyBudgets(scale), Math.max(600, Math.floor(1500 * scale)), 0);
      finalSize = packageSize(finalPackage);
    }
  }

  /* Remove duplicate sourceLinks only when they are the cause of an overage. */
  if (finalSize > dynamicTargetChars) {
    const copy = JSON.parse(JSON.stringify(finalPackage));
    copy.sourceLinks = undefined;
    if (copy.evidenceUniverse) copy.evidenceUniverse.sourceLinks = [];
    finalPackage = copy;
    finalSize = packageSize(finalPackage);
  }

  /* Remove only the nested duplicate registry; keep the canonical top-level registry. */
  if (finalSize > MAX_TOTAL_PACKAGE_CHARS) {
    const copy = JSON.parse(JSON.stringify(finalPackage));
    if (copy?.evidenceUniverse) copy.evidenceUniverse.sourceRegistry = undefined;
    finalPackage = copy;
    finalSize = packageSize(finalPackage);
  }

  // Do not silently reduce evidence bodies to one-character remnants merely
  // to force a package under the transport ceiling. The validation below
  // returns an explicit failure when the meaningful evidence cannot fit.

  const finalEvidenceUniverse = finalPackage?.evidenceUniverse || {};
  const finalPcfWebsiteSelectedChars =
    (Array.isArray(finalEvidenceUniverse.websiteSources) ? finalEvidenceUniverse.websiteSources : [])
      .reduce((sum, item) => sum + String(item.content || "").length, 0);
  const additionalPlatformContentChars =
    (Array.isArray(finalEvidenceUniverse.websiteScraperSources) ? finalEvidenceUniverse.websiteScraperSources : []).reduce((sum, item) => sum + String(item.content || "").length, 0) +
    (Array.isArray(finalEvidenceUniverse.linkedinPosts) ? finalEvidenceUniverse.linkedinPosts : []).reduce((sum, item) => sum + String(item.content || "").length, 0) +
    (Array.isArray(finalEvidenceUniverse.linkedinArticles) ? finalEvidenceUniverse.linkedinArticles : []).reduce((sum, item) => sum + String(item.content || "").length, 0) +
    String(finalEvidenceUniverse.githubEvidence?.description || "").length +
    String(finalEvidenceUniverse.githubEvidence?.content || "").length +
    (Array.isArray(finalEvidenceUniverse.xPosts) ? finalEvidenceUniverse.xPosts : []).reduce((sum, item) => sum + String(item.content || "").length, 0) +
    (Array.isArray(finalEvidenceUniverse.thirdPartyProducts) ? finalEvidenceUniverse.thirdPartyProducts : []).reduce((sum, item) => sum + String(item.content || "").length, 0) +
    (Array.isArray(finalEvidenceUniverse.thirdPartyReviews) ? finalEvidenceUniverse.thirdPartyReviews : []).reduce((sum, item) => sum + String(item.content || "").length, 0) +
    String(finalEvidenceUniverse.linkedinProfile?.headline || "").length +
    String(finalEvidenceUniverse.linkedinProfile?.about || "").length +
    String(finalEvidenceUniverse.xProfile?.headline || "").length +
    String(finalEvidenceUniverse.xProfile?.about || "").length;

if (finalSize > ECB_TRANSPORT_LIMIT || additionalPlatformContentChars > MAX_ADDITIONAL_PLATFORM_CONTENT_CHARS) {
    /*
     * Fail closed only as a genuinely impossible structural case,
     * after all meaningful evidence-preserving reductions. This is
     * intentionally NOT the old destructive compression behavior.
     */
    console.error(
      "ECB_MEANINGFUL_BUDGET_EXCEEDED",
      JSON.stringify({
        finalSize,
        maxAllowed: ECB_TRANSPORT_LIMIT,
        additionalPlatformContentChars,
        maxAdditionalPlatformContentChars: MAX_ADDITIONAL_PLATFORM_CONTENT_CHARS,
        destructiveCharacterCompaction: false
      })
    );

    return {
      success: false,
      reason:
        `ECB package exceeds the 1.6M total-package or 100K additional-platform evidence budget after evidence-preserving reduction.`,
      loop7Package: null,
      compressionStats: {
        originalChars: originalUniversalSize,
        attemptedChars: finalSize,
        maxAllowedChars: MAX_TOTAL_PACKAGE_CHARS,
        destructiveCompression: false
      }
    };
  }

  console.log(
    "ECB_FINAL_EXPORT_AUDIT",
    JSON.stringify(
      {
        finalSize,
        sourceRegistryCount: finalPackage?.sourceRegistry?.length || 0,
        sourceStreamCounts: {
          pcfWebsite: finalPackage?.evidenceUniverse?.websiteSources?.length || 0,
          cebWebsiteScraper: finalPackage?.evidenceUniverse?.websiteScraperSources?.length || 0,
          githubPCF: finalPackage?.evidenceUniverse?.githubEvidence ? 1 : 0,
          linkedinProfile: finalPackage?.evidenceUniverse?.linkedinProfile ? 1 : 0,
          linkedinPosts: finalPackage?.evidenceUniverse?.linkedinPosts?.length || 0,
          linkedinArticles: finalPackage?.evidenceUniverse?.linkedinArticles?.length || 0,
          xProfile: finalPackage?.evidenceUniverse?.xProfile ? 1 : 0,
          xPosts: finalPackage?.evidenceUniverse?.xPosts?.length || 0,
          thirdPartyProducts: finalPackage?.evidenceUniverse?.thirdPartyProducts?.length || 0,
          thirdPartyReviews: finalPackage?.evidenceUniverse?.thirdPartyReviews?.length || 0,
          capterraReviews: finalPackage?.evidenceUniverse?.capterraReviews?.length || 0,
          capterraReviewsWithReviewerName: (finalPackage?.evidenceUniverse?.capterraReviews || []).filter(item => !!item.reviewerName).length,
          capterraReviewsWithPublishedDate: (finalPackage?.evidenceUniverse?.capterraReviews || []).filter(item => !!item.publishedDate).length,
          capterraReviewsWithPermalink: (finalPackage?.evidenceUniverse?.capterraReviews || []).filter(item => !!item.url).length,
          reddit: 0
        },
        websiteScraperSources: Array.isArray(finalPackage?.evidenceUniverse?.websiteScraperSources)
          ? finalPackage.evidenceUniverse.websiteScraperSources.map(source => ({
              sourceId: source.sourceId,
              title: source.title,
              pageCategory: source.pageCategory || null,
              chars: String(source.content || "").length,
              url: source.url || null
            }))
          : [],
        websiteSources: Array.isArray(finalPackage?.evidenceUniverse?.websiteSources)
          ? finalPackage.evidenceUniverse.websiteSources.map(source => ({
              sourceId: source.sourceId,
              title: source.title,
              chars: String(source.content || "").length,
              content: String(source.content || "").slice(0, 300),
              url: source.url || null
            }))
          : [],
        linkedinProfile: finalPackage?.evidenceUniverse?.linkedinProfile
          ? {
              sourceId: finalPackage.evidenceUniverse.linkedinProfile.sourceId,
              headlineChars: String(finalPackage.evidenceUniverse.linkedinProfile.headline || "").length,
              aboutChars: String(finalPackage.evidenceUniverse.linkedinProfile.about || "").length,
              aboutPreview: String(finalPackage.evidenceUniverse.linkedinProfile.about || "").slice(0, 300)
            }
          : null,
        linkedinPosts: Array.isArray(finalPackage?.evidenceUniverse?.linkedinPosts)
          ? finalPackage.evidenceUniverse.linkedinPosts.map(post => ({
              sourceId: post.sourceId,
              title: post.title,
              chars: String(post.content || "").length,
              content: String(post.content || "").slice(0, 300),
              url: post.url || null
            }))
          : [],
        linkedinArticles: Array.isArray(finalPackage?.evidenceUniverse?.linkedinArticles)
          ? finalPackage.evidenceUniverse.linkedinArticles.map(article => ({
              sourceId: article.sourceId,
              title: article.title,
              chars: String(article.content || "").length,
              content: String(article.content || "").slice(0, 300),
              url: article.url || null
            }))
          : [],
        xProfile: finalPackage?.evidenceUniverse?.xProfile || null,
        xPosts: finalPackage?.evidenceUniverse?.xPosts?.length || 0,
        redditProfile: finalPackage?.evidenceUniverse?.redditProfile || null,
        redditPosts: finalPackage?.evidenceUniverse?.redditPosts?.length || 0,
        githubEvidence: finalPackage?.evidenceUniverse?.githubEvidence
          ? {
              sourceId: finalPackage.evidenceUniverse.githubEvidence.sourceId,
              title: finalPackage.evidenceUniverse.githubEvidence.title,
              descriptionChars: String(finalPackage.evidenceUniverse.githubEvidence.description || "").length,
              contentChars: String(finalPackage.evidenceUniverse.githubEvidence.content || "").length,
              descriptionPreview: String(finalPackage.evidenceUniverse.githubEvidence.description || "").slice(0, 300),
              contentPreview: String(finalPackage.evidenceUniverse.githubEvidence.content || "").slice(0, 300),
              url: finalPackage.evidenceUniverse.githubEvidence.url || null
            }
          : null,
        signalMaster: finalPackage?.evidenceUniverse?.signalMaster || null
      },
      null,
      2
    )
  );

  console.log(
    "ECB_FINAL_PACKAGE_SIZE",
    finalSize
  );

  console.log(
    "ECB_COMPRESSION_AUDIT",
    JSON.stringify({
      originalChars: originalUniversalSize,
      finalChars: finalSize,
      targetChars: dynamicTargetChars,
      compressionTriggered: preCompressionPackageSize > MAX_TOTAL_PACKAGE_CHARS || needsAdditionalBudgeting || websitePageBudgets.compressionRequired,
      hardCapExceededAfterCompression: finalSize > MAX_TOTAL_PACKAGE_CHARS,
      maxAllowedChars: MAX_TOTAL_PACKAGE_CHARS,
      websiteSources: websiteSources.length,
      pcfWebsiteSources: websiteSources.length,
      websiteScraperSources: websiteScraperSources.length,
      cebWebsiteScraperSources: websiteScraperSources.length,
      sourceContentCharsByStream: {
        pcfWebsite: websiteSources.reduce((sum, source) => sum + String(source.content || "").length, 0),
        cebWebsiteScraper: websiteScraperSources.reduce((sum, source) => sum + String(source.content || "").length, 0),
        githubPCF: String(githubEvidence?.content || "").length,
        linkedinPosts: linkedinPosts.reduce((sum, source) => sum + String(source.content || "").length, 0),
        linkedinArticles: linkedinArticles.reduce((sum, source) => sum + String(source.content || "").length, 0),
        xPosts: xPosts.reduce((sum, source) => sum + String(source.content || "").length, 0)
      },
      linkedinPosts: linkedinPosts.length,
      linkedinArticles: linkedinArticles.length,
      profile: !!profile,
      githubSources: githubEvidence ? 1 : 0,
      xProfile: xProfile ? 1 : 0,
      xPosts: xPosts.length,
      redditProfile: redditProfile ? 1 : 0,
      redditPosts: redditPosts.length,
      urlsRetained: sourceRegistry.length,
      evidenceSourcesRetained: sourceRegistry.length,
      meaningfulCompression: finalSize < preCompressionPackageSize,
      hardCapOnlyCompression: true,
      websitePageCompressionApplied: websitePageBudgets.compressionRequired,
      destructiveCharacterCompaction: false,
      linksModified: false
    })
  );

  void truthLoopPackage;

  return {
    success: true,
    loop7Package: finalPackage,
    compressionStats: {
      originalChars: originalUniversalSize,
      compressedChars: finalSize,
      targetChars: dynamicTargetChars,
      maxAllowedChars: MAX_TOTAL_PACKAGE_CHARS,
      maxPcfWebsiteContentChars: MAX_PCF_WEBSITE_CONTENT_CHARS,
      maxPcfWebsiteCharsPerSource: null,
      pcfWebsiteSourcesCapped: (Array.isArray(finalEvidenceUniverse.websiteSources) ? finalEvidenceUniverse.websiteSources : []).filter(item => item.contentCompressionApplied).length,
      maxAdditionalPlatformContentChars: MAX_ADDITIONAL_PLATFORM_CONTENT_CHARS,
      additionalPlatformContentChars,
      maxTotalPackageChars: MAX_TOTAL_PACKAGE_CHARS,
      pcfWebsiteOriginalChars,
      pcfWebsiteSelectedChars: finalPcfWebsiteSelectedChars,
      pcfWebsiteOmittedChars: Math.max(0, pcfWebsiteOriginalChars - finalPcfWebsiteSelectedChars),
      pcfWebsiteCapApplied: finalPcfWebsiteSelectedChars < pcfWebsiteOriginalChars,
      pcfWebsiteContentBudget: MAX_PCF_WEBSITE_CONTENT_CHARS,
      pcfWebsiteAllocatedChars: websitePageBudgets.allocatedChars,
      pcfWebsiteCompressionRequired: websitePageBudgets.compressionRequired,
      websitePageSelection: websitePageSelection.categoryCounts,
      compressionTriggered: preCompressionPackageSize > MAX_TOTAL_PACKAGE_CHARS || needsAdditionalBudgeting || websitePageBudgets.compressionRequired,
      hardCapExceededAfterCompression: finalSize > MAX_TOTAL_PACKAGE_CHARS,
      websiteSources: websiteSources.length,
      websiteScraperSources: websiteScraperSources.length,
      linkedInPosts: linkedinPosts.length,
      linkedInArticles: linkedinArticles.length,
      githubSources: githubEvidence ? 1 : 0,
      xProfile: xProfile ? 1 : 0,
      xPosts: xPosts.length,
      redditProfile: redditProfile ? 1 : 0,
      redditPosts: redditPosts.length,
      additionalEvidenceItems: (githubEvidence ? 1 : 0) + (xProfile ? 1 : 0) + xPosts.length + (redditProfile ? 1 : 0) + redditPosts.length,
      linkedinPostLimit: MAX_LINKEDIN_POSTS,
      xPostLimit: MAX_X_POSTS,
      redditPostLimit: MAX_REDDIT_POSTS,
      linkedinProfiles: profile ? 1 : 0,
      urlsRetained: sourceRegistry.length,
      evidenceSourcesRetained: sourceRegistry.length,
      meaningfulCompression: finalSize < preCompressionPackageSize,
      hardCapOnlyCompression: true,
      websitePageCompressionApplied: websitePageBudgets.compressionRequired,
      destructiveCharacterCompaction: false,
      linksModified: false
    }
  };
}

export {
  loadEvidenceCompressionBrain
};
