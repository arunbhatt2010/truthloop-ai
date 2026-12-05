/* ============================================================
   PUBLIC CONTENT FETCHER v7 — PUBLIC WEB DISCOVERY + FIRST-PARTY/EXTERNAL EVIDENCE
   TruthLoop Universal Public Evidence Pipeline

   Responsibility:
   Fetch -> Discover -> Search -> Crawl -> Deduplicate -> Clean -> Extract -> Export

   Design rules:
   - No OAuth
   - No Connected Apps
   - No LLM calls
   - No Pattern Detection
   - No Ranking of people/entities
   - No Report Generation
   - Preserve source-backed public evidence
   - Discover first-party content, public profile links and sitemaps
   - Search the public web for external subject-related sources
   - Fetch original pages; never treat search snippets as evidence
   - Deduplicate external pages against first-party website content
   - Prefer visible public content over metadata-only evidence
   - Keep output compatible with CrossEvidenceBrain
   ============================================================ */

const DEFAULT_TIMEOUT_MS = 12000;

const MAX_VISIBLE_TEXT = 50000;
const MAX_LINKS = 250;
const MAX_SOCIAL_LINKS = 60;
const MAX_HEADINGS = 60;
const MAX_POSTS = 10;
const MAX_ARTICLES = 40;
const MAX_EVIDENCE = 250;

const MAX_SOURCES = 50;
// Allow retries after unavailable pages so one or two fetch failures do not
// consume the complete 50-page website evidence allowance.
const MAX_FETCH_ATTEMPTS = 75;
const MAX_SITEMAP_URLS = 200;
const MAX_SITEMAPS = 10;
const MAX_CONTENT_LINKS = 100;
// Preserve the full set of public platform domains used for outbound-link
// discovery. Hostname matching replaces the former full-URL regex checks so a
// normal website path/query containing a platform name is not misidentified.
const PUBLIC_PLATFORM_HOSTS = [
    ["linkedin", "linkedin.com"],
    ["github", "github.com"],
    ["facebook", "facebook.com"],
    ["instagram", "instagram.com"],
    ["x", "x.com"],
    ["x", "twitter.com"],
    ["youtube", "youtube.com"],
    ["youtube", "youtu.be"],
    ["medium", "medium.com"],
    ["substack", "substack.com"],
    ["reddit", "reddit.com"],
    ["indiehackers", "indiehackers.com"],
    ["producthunt", "producthunt.com"],
    ["crunchbase", "crunchbase.com"],
    ["behance", "behance.net"],
    ["dribbble", "dribbble.com"],
    ["threads", "threads.net"],
    ["tiktok", "tiktok.com"],
    ["pinterest", "pinterest.com"],
    ["quora", "quora.com"],
    ["devto", "dev.to"],
    ["hashnode", "hashnode.com"],
    ["gitlab", "gitlab.com"]
];

function isKnownPublicPlatformUrl(value = "") {
    try {
        const hostname = new URL(String(value)).hostname.toLowerCase().replace(/\.$/, "");
        return PUBLIC_PLATFORM_HOSTS.some(([, domain]) =>
            hostname === domain || hostname.endsWith(`.${domain}`)
        );
    } catch {
        return false;
    }
}

const LEGAL_PATH_PATTERNS = [
    /(?:^|\/)privacy(?:-policy)?(?:\.|\/|$)/i,
    /(?:^|\/)cookie(?:-policy)?(?:\.|\/|$)/i,
    /(?:^|\/)terms(?:-and-conditions)?(?:\.|\/|$)/i,
    /(?:^|\/)disclaimer(?:\.|\/|$)/i,
    /(?:^|\/)contact(?:-us)?(?:\.|\/|$)/i
];

const CONTENT_PATH_PATTERNS = [
    /(?:^|\/)(?:article|articles|blog|blogs|post|posts|news|insight|insights|guide|guides|resource|resources|learn|tutorial|tutorials|case-study|case-studies|story|stories|writing|essay|essays|journal|research|academy|library|knowledge|perspective|perspectives|newsletter)(?:\/|\.|$)/i,
    /\/\d{4}\/\d{1,2}\/\d{1,2}\//i,
    /\/(?:20\d{2})(?:\/|$)/i
];
// Only actual social/community networks are treated as primary platform URLs.
// The broader PUBLIC_PLATFORM_HOSTS list above is intentionally retained for
// extracting outbound public profile/community links from website pages.
// Parsing the hostname (rather than regex-matching the full URL) prevents a
// company website, subdomain, path, query, or page text from being mistaken
// for a platform merely because it contains a platform name.
const SOCIAL_PLATFORM_HOSTS = [
    ["linkedin", "linkedin.com"],
    ["facebook", "facebook.com"],
    ["instagram", "instagram.com"],
    ["x", "x.com"],
    ["x", "twitter.com"],
    ["youtube", "youtube.com"],
    ["youtube", "youtu.be"],
    ["reddit", "reddit.com"],
    ["threads", "threads.net"],
    ["tiktok", "tiktok.com"],
    ["pinterest", "pinterest.com"],
    ["quora", "quora.com"],
    ["behance", "behance.net"],
    ["dribbble", "dribbble.com"]
];

function detectPlatform(url = "") {
    try {
        const parsed = new URL(String(url));
        if (!/^https?:$/.test(parsed.protocol)) return "unknown";
        const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
        for (const [platform, domain] of SOCIAL_PLATFORM_HOSTS) {
            if (hostname === domain || hostname.endsWith(`.${domain}`)) return platform;
        }
        return "website";
    } catch {
        return "unknown";
    }
}

function normalizeUrl(value = "", baseUrl = "") {
    if (typeof value !== "string") return "";

    const cleaned = value
        .trim()
        .replace(/[<>'\]\[),.;]+$/g, "")
        .replace(/^\s*[([{]+/, "");

    if (!cleaned) return "";
    if (/^javascript:/i.test(cleaned)) return "";
    if (/^mailto:/i.test(cleaned)) return "";
    if (/^tel:/i.test(cleaned)) return "";

    if (/^\/\//.test(cleaned)) {
        try {
            return new URL(`https:${cleaned}`).toString();
        } catch {
            return "";
        }
    }

    try {
        const absolute = /^https?:\/\//i.test(cleaned)
            ? cleaned
            : baseUrl
                ? new URL(cleaned, baseUrl).toString()
                : "";

        if (!absolute) return "";

        const url = new URL(absolute);
        if (!/^https?:$/.test(url.protocol)) return "";

        url.hash = "";
        return url.toString();
    } catch {
        return "";
    }
}

function decodeHtml(value = "") {
    if (typeof value !== "string") return "";

    return value
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&#8217;|&#x2019;/gi, "'")
        .replace(/&#8216;|&#x2018;/gi, "'")
        .replace(/&#8220;|&#x201C;/gi, '"')
        .replace(/&#8221;|&#x201D;/gi, '"')
        .replace(/&#8211;|&#x2013;/gi, "-")
        .replace(/&#8212;|&#x2014;/gi, "-")
        .replace(/&#8230;|&#x2026;/gi, "...");
}

function cleanText(value = "", max = MAX_VISIBLE_TEXT) {
    if (typeof value !== "string") return "";

    return decodeHtml(value)
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
        .replace(/<template[\s\S]*?<\/template>/gi, " ")
        .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\u0000/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, max);
}

function stripTags(value = "") {
    return cleanText(value, MAX_VISIBLE_TEXT);
}

function unique(values = [], limit = 50, baseUrl = "") {
    const seen = new Set();
    const output = [];

    for (const value of values) {
        const normalized = normalizeUrl(value, baseUrl);
        if (!normalized || seen.has(normalized)) continue;
        seen.add(normalized);
        output.push(normalized);
        if (output.length >= limit) break;
    }

    return output;
}

function extractMeta(html = "", name = "") {
    const source = String(html);
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    const patterns = [
        new RegExp(`<meta[^>]+(?:name|property)=["']${escaped}["'][^>]+content=["']([^"']*)["'][^>]*>`, "i"),
        new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:name|property)=["']${escaped}["'][^>]*>`, "i")
    ];

    for (const pattern of patterns) {
        const match = source.match(pattern);
        if (match?.[1]) return decodeHtml(match[1]).trim();
    }

    return "";
}

function extractTitle(html = "") {
    return stripTags(
        html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || ""
    ).slice(0, 300);
}

function extractCanonical(html = "", baseUrl = "") {
    const match = html.match(/<link[^>]+rel=["'][^"']*canonical[^"']*["'][^>]+href=["']([^"']+)["'][^>]*>/i)
        || html.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["'][^"']*canonical[^"']*["'][^>]*>/i);

    return normalizeUrl(match?.[1] || "", baseUrl) || null;
}

function extractAuthor(html = "") {
    return (
        extractMeta(html, "author") ||
        extractMeta(html, "article:author") ||
        extractMeta(html, "profile:first_name") ||
        ""
    ).slice(0, 200);
}

function extractDate(html = "") {
    return (
        extractMeta(html, "article:published_time") ||
        extractMeta(html, "datePublished") ||
        extractMeta(html, "publish-date") ||
        extractMeta(html, "date") ||
        ""
    ).slice(0, 100);
}

function extractHeadings(html = "") {
    const output = [];
    const regex = /<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/gi;
    let match;

    while ((match = regex.exec(html)) && output.length < MAX_HEADINGS) {
        const value = stripTags(match[1]);
        if (value) output.push(value.slice(0, 240));
    }

    return output;
}

function extractText(html = "") {
    return cleanText(html, MAX_VISIBLE_TEXT);
}

function extractHrefLinks(html = "", baseUrl = "") {
    const output = [];
    const regex = /<a\b[^>]*href=["']([^"']+)["'][^>]*>/gi;
    let match;

    while ((match = regex.exec(html)) && output.length < MAX_LINKS * 2) {
        const raw = match[1].trim();
        if (!raw || raw.startsWith("#")) continue;

        const url = normalizeUrl(raw, baseUrl);
        if (!url) continue;

        output.push(url);
    }

    return unique(output, MAX_LINKS);
}

function extractAnchorLinkTexts(html = "", baseUrl = "") {
    const output = [];
    const seen = new Set();
    const regex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = regex.exec(String(html))) && output.length < MAX_LINKS) {
        const attrs = match[1] || "";
        const href = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1] || "";
        const url = normalizeUrl(href, baseUrl);
        if (!url) continue;
        const text = cleanText(stripTags(match[2] || ""), 180);
        const title = cleanText(
            attrs.match(/\b(?:title|aria-label)\s*=\s*["']([^"']+)["']/i)?.[1] || "",
            180
        );
        const label = text || title;
        if (!label) continue;
        const key = `${url}|${label.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        output.push({ text: label, url, title: title || null });
    }
    return output;
}

function extractSocialLinks(html = "", baseUrl = "") {
    const hrefLinks = extractHrefLinks(html, baseUrl);
    const rawMatches = html.match(/https?:\/\/[^\s"'<>]+/gi) || [];

    return unique(
        [...hrefLinks, ...rawMatches].filter(isKnownPublicPlatformUrl),
        MAX_SOCIAL_LINKS
    );
}

function parseJsonLd(html = "") {
    const items = [];
    const regex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let match;

    while ((match = regex.exec(html)) && items.length < 40) {
        try {
            const parsed = JSON.parse(match[1].trim());
            if (Array.isArray(parsed)) items.push(...parsed);
            else items.push(parsed);
        } catch {
            // Invalid JSON-LD is ignored.
        }
    }

    return items.slice(0, 100);
}

function flattenJsonLd(value, out = []) {
    if (!value || out.length >= 150) return out;

    if (Array.isArray(value)) {
        for (const item of value) flattenJsonLd(item, out);
        return out;
    }

    if (typeof value !== "object") return out;

    if (value.mainEntity && typeof value.mainEntity === "object") {
        flattenJsonLd(value.mainEntity, out);
    }

    if (Array.isArray(value.itemListElement)) {
        flattenJsonLd(value.itemListElement, out);
    }

    if (value.item && typeof value.item === "object") {
        flattenJsonLd(value.item, out);
    }

    out.push(value);
    return out;
}

function extractJsonLdSocialLinks(html = "", sourceUrl = "") {
    const jsonLd = flattenJsonLd(parseJsonLd(html));
    const links = [];

    for (const item of jsonLd) {

        if (Array.isArray(item.sameAs)) {
            links.push(...item.sameAs);
        }

        if (typeof item.sameAs === "string") {
            links.push(item.sameAs);
        }

        if (item.author?.sameAs) {
            if (Array.isArray(item.author.sameAs)) {
                links.push(...item.author.sameAs);
            } else {
                links.push(item.author.sameAs);
            }
        }

        if (item.publisher?.sameAs) {
            if (Array.isArray(item.publisher.sameAs)) {
                links.push(...item.publisher.sameAs);
            } else {
                links.push(item.publisher.sameAs);
            }
        }

        if (item.url) {
            links.push(item.url);
        }
    }

    return unique(
        links.filter(isKnownPublicPlatformUrl),
        MAX_SOCIAL_LINKS
    );
}

function extractStructuredContent(html = "", baseUrl = "") {
    const jsonLd = flattenJsonLd(parseJsonLd(html));
    const posts = [];
    const articles = [];

    for (const item of jsonLd) {
        const rawType = item?.["@type"];
        const type = Array.isArray(rawType)
            ? rawType.join(",")
            : String(rawType || "");

        const headline = cleanText(item?.headline || item?.name || "", 300);
        const description = cleanText(item?.description || item?.text || "", MAX_VISIBLE_TEXT);
        const url = normalizeUrl(
            typeof item?.mainEntityOfPage === "object"
                ? item?.mainEntityOfPage?.["@id"] || item?.mainEntityOfPage?.url || ""
                : item?.url || item?.mainEntityOfPage || "",
            baseUrl
        );
        const author = typeof item?.author === "string"
            ? item.author
            : cleanText(item?.author?.name || "", 200);
        const datePublished = cleanText(
            item?.datePublished || item?.uploadDate || "",
            80
        );

        if (!headline && !description && !url) continue;

        const record = {
            title: headline || null,
            description: description || null,
            url: url || null,
            author: author || null,
            publishedAt: datePublished || null,
            sourceType: type || null
        };

        if (/article|newsarticle|blogposting|techarticle|report/i.test(type)) {
            articles.push(record);
        } else if (/socialmediaposting|discussionforum/i.test(type)) {
            posts.push(record);
        }
    }

    return {
        posts: posts.slice(0, MAX_POSTS),
        articles: articles.slice(0, MAX_ARTICLES)
    };
}
function extractArticleBlocks(html = "", baseUrl = "") {
    const articles = [];
    const seen = new Set();

    const patterns = [
        /<(article)\b[^>]*>([\s\S]*?)<\/article>/gi,
        /<(main)\b[^>]*>([\s\S]*?)<\/main>/gi,
        /<(section)\b[^>]*(?:article|post|entry|blog|content|story|insight)[^>]*>([\s\S]*?)<\/section>/gi,
        /<div\b[^>]*(?:class|id)=["'][^"']*(?:article|post|entry|blog|content|story|insight|excerpt)[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi
    ];

    for (const regex of patterns) {
        let match;

        while ((match = regex.exec(html)) && articles.length < MAX_ARTICLES * 2) {
            const block = match[2] ?? match[1] ?? "";
            const text = cleanText(block, MAX_VISIBLE_TEXT);
            if (text.length < 180) continue;

            const heading = stripTags(
                block.match(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i)?.[1] || ""
            );

            const link = normalizeUrl(
                block.match(/<a\b[^>]*href=["']([^"']+)["'][^>]*>/i)?.[1] || "",
                baseUrl
            );

            const fingerprint = `${heading}|${text.slice(0, 500)}|${link}`;
            if (seen.has(fingerprint)) continue;
            seen.add(fingerprint);

            articles.push({
                title: heading || null,
                description: text,
                url: link || null,
                author: null,
                publishedAt: null,
                sourceType: "html-heuristic"
            });
        }
    }

    return articles.slice(0, MAX_ARTICLES);
}

function extractContentCandidates(html = "", baseUrl = "") {
    const candidates = [];
    const seen = new Set();

    const pushCandidate = (title, description, url, sourceType) => {
        const cleanTitle = cleanText(title, 300);
        const cleanDescription = cleanText(description, MAX_VISIBLE_TEXT);
        const normalizedUrl = normalizeUrl(url || "", baseUrl);
        if (!cleanTitle && !cleanDescription) return;

        const fingerprint = `${cleanTitle}|${cleanDescription.slice(0, 300)}|${normalizedUrl}`;
        if (seen.has(fingerprint)) return;
        seen.add(fingerprint);

        candidates.push({
            title: cleanTitle || null,
            description: cleanDescription || null,
            url: normalizedUrl || null,
            sourceType: sourceType || "html-content"
        });
    };

    const linkRegex = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let linkMatch;

    while ((linkMatch = linkRegex.exec(html)) && candidates.length < MAX_CONTENT_LINKS) {
        const href = normalizeUrl(linkMatch[1], baseUrl);
        if (!href || !looksLikeContentUrl(href)) continue;

        const anchorText = stripTags(linkMatch[2]);
        if (anchorText.length < 8) continue;

        pushCandidate(
            anchorText,
            anchorText,
            href,
            "content-link"
        );
    }

    const headings = extractHeadings(html);
    for (const heading of headings) {
        if (!looksLikeContentTitle(heading)) continue;
        pushCandidate(heading, heading, "", "content-heading");
    }

    return candidates.slice(0, MAX_CONTENT_LINKS);
}

function looksLikeContentTitle(value = "") {
    const text = String(value).trim();
    if (text.length < 10 || text.length > 220) return false;

    return /\?|\bwhy\b|\bhow\b|\bwhat\b|\bguide\b|\btips?\b|\bways?\b|\bprinciples?\b|\bmistakes?\b|\bbeginner|\blearn|\busing\b|\bintelligence\b|\bpsychology\b|\bsystems?\b/i.test(text);
}

function looksLikeContentUrl(url = "") {
    try {
        const parsed = new URL(url);
        const path = `${parsed.pathname}${parsed.search}`;
        if (LEGAL_PATH_PATTERNS.some(pattern => pattern.test(parsed.pathname))) return false;
        return CONTENT_PATH_PATTERNS.some(pattern => pattern.test(path));
    } catch {
        return false;
    }
}

function isLegalUrl(url = "") {
    try {
        return LEGAL_PATH_PATTERNS.some(pattern => pattern.test(new URL(url).pathname));
    } catch {
        return false;
    }
}

function isSameHost(a = "", b = "") {
    try {
        return new URL(a).hostname.replace(/^www\./i, "") === new URL(b).hostname.replace(/^www\./i, "");
    } catch {
        return false;
    }
}

function scoreUrl(url = "", rootUrl = "") {
    if (!url) return -1000;

    const platform = detectPlatform(url);
    let score = 0;

    if (platform !== "website") score += 100;
    if (isSameHost(url, rootUrl)) score += 40;
    if (looksLikeContentUrl(url)) score += 120;
    if (isLegalUrl(url)) score -= 200;

    try {
        const path = new URL(url).pathname.toLowerCase();
        if (/\/author(?:\/|-)/i.test(path)) score += 90;
        if (/\/about(?:-us)?(?:\/|\.)/i.test(path)) score += 50;
        if (/\/(?:blog|articles?|posts?|insights?|resources?|guides?)(?:\/|\.|$)/i.test(path)) score += 110;
        if (/\.(?:pdf|zip|rar|7z|mp4|mp3|webp|png|jpg|jpeg|gif|svg|ico|css|js)$/i.test(path)) score -= 200;
    } catch {
        // Ignore malformed URLs.
    }

    return score;
}

function sortQueue(queue = [], rootUrl = "") {
    return queue
        .filter(Boolean)
        .sort((a, b) => scoreUrl(b, rootUrl) - scoreUrl(a, rootUrl));
}

function extractSitemapLocs(text = "", baseUrl = "") {
    const matches = text.match(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi) || [];

    return unique(
        matches.map(value =>
            value
                .replace(/^\s*<loc>\s*/i, "")
                .replace(/\s*<\/loc>\s*$/i, "")
                .trim()
        ),
        MAX_SITEMAP_URLS,
        baseUrl
    );
}

async function discoverSitemapUrls(rootUrl = "") {
    let origin = "";

    try {
        origin = new URL(rootUrl).origin;
    } catch {
        return [];
    }

    const discoveredSitemaps = new Set();

    const candidates = [
    `${origin}/sitemap.xml`,
    `${origin}/sitemap_index.xml`,
    `${origin}/sitemap-index.xml`,
    `${origin}/wp-sitemap.xml`,

    `${origin}/post-sitemap.xml`,
    `${origin}/page-sitemap.xml`,
    `${origin}/author-sitemap.xml`,
    `${origin}/category-sitemap.xml`,
    `${origin}/news-sitemap.xml`,
    `${origin}/blog-sitemap.xml`
];

    try {
        const robotsResponse = await fetchWithTimeout(`${origin}/robots.txt`);
        if (robotsResponse.ok) {
            const robotsText = await robotsResponse.text();
            const robotMatches = robotsText.match(/^\s*Sitemap:\s*(\S+)/gim) || [];
            for (const line of robotMatches) {
                const match = line.match(/^\s*Sitemap:\s*(\S+)/i);
                const sitemap = normalizeUrl(match?.[1] || "", origin);
                if (sitemap) candidates.push(sitemap);
            }
        }
    } catch {
        // robots.txt is optional.
    }

    for (const sitemapUrl of unique(candidates, MAX_SITEMAPS, origin)) {
        if (discoveredSitemaps.has(sitemapUrl)) continue;
        discoveredSitemaps.add(sitemapUrl);

        try {
            const response = await fetchWithTimeout(sitemapUrl);
            if (!response.ok) continue;

            const xml = await response.text();
            const locs = extractSitemapLocs(xml, sitemapUrl);

            for (const loc of locs) {
                if (/sitemap(?:[_-]index)?\.xml/i.test(loc) || /\/sitemap/i.test(loc)) {
                    if (discoveredSitemaps.size < MAX_SITEMAPS) {
                        discoveredSitemaps.add(loc);
                    }
                }
            }
        } catch {
            // Ignore unavailable sitemap candidates.
        }
    }

    const finalSitemapUrls = [...discoveredSitemaps].slice(0, MAX_SITEMAPS);
    const contentUrls = [];

    for (const sitemapUrl of finalSitemapUrls) {
        try {
            const response = await fetchWithTimeout(sitemapUrl);
            if (!response.ok) continue;
            const xml = await response.text();
            const locs = extractSitemapLocs(xml, sitemapUrl);
            contentUrls.push(...locs);
        } catch {
            // Ignore individual sitemap failures.
        }
    }

    return unique(contentUrls, MAX_SITEMAP_URLS, rootUrl)
        .filter(url => !isLegalUrl(url))
        .filter(url => !/\.(?:xml|txt|css|js|png|jpg|jpeg|gif|webp|svg|ico|mp4|mp3|zip|rar)$/i.test(url));
}



const MAX_WEBSITE_POST_CANDIDATES = 200;
// The root page is retained separately; up to 49 additional relevant pages are selected.

const WEBSITE_PAGE_CATEGORY_RULES = [
    { category: "financial_disclosures", weight: 150, pattern: /\b(investor relations?|investors?|annual reports?|financial results?|quarterly results?|financial statements?|revenue|profit and loss|balance sheets?|cash flow|earnings|shareholders?|stock information|funding disclosures?|credit ratings?|prospectus|filings?)\b/i },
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

function classifyWebsitePage(source = {}) {
    const url = String(source?.sourceUrl || source?.canonicalUrl || "");
    const title = String(source?.title || source?.ogTitle || "");
    const headings = Array.isArray(source?.headings) ? source.headings.join(" ") : "";
    const description = String(source?.description || "");
    const visibleText = String(source?.visibleText || "").slice(0, 7000);
    const searchable = `${url} ${title} ${headings} ${description} ${visibleText}`.toLowerCase();
    const categories = WEBSITE_PAGE_CATEGORY_RULES
        .filter(rule => rule.pattern.test(searchable))
        .map(rule => rule.category);
    const pageCategory = categories[0] || "general_company_information";
    const rule = WEBSITE_PAGE_CATEGORY_RULES.find(item => item.category === pageCategory);
    const investigationSections = {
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
    return {
        pageCategory,
        pageCategories: categories.length ? [...new Set(categories)] : [pageCategory],
        investigationSections: investigationSections[pageCategory] || investigationSections.general_company_information,
        collectionPurpose: "public_company_due_diligence",
        categoryPriority: rule?.weight || 20
    };
}

function isWebsitePostSource(source = {}, rootUrl = "") {
    const url = source?.sourceUrl || source?.canonicalUrl || "";
    const normalized = normalizeUrl(url);
    const rootNormalized = normalizeUrl(rootUrl);
    if (!normalized || normalized === rootNormalized) return false;
    if (isLegalUrl(normalized)) return false;

    try {
        const path = new URL(normalized).pathname.toLowerCase();
        const isPrimaryHost = rootNormalized && isSameHost(normalized, rootNormalized);
        if (isPrimaryHost && (path === "/app" || path === "/app/" || path === "/" || path === "")) return false;
    } catch {}

    const visibleLength = Number(source?.visibleText?.length || 0);
    const articleCount = Array.isArray(source?.articles) ? source.articles.length : 0;
    const postCount = Array.isArray(source?.posts) ? source.posts.length : 0;
    const evidenceCount = Array.isArray(source?.publicEvidence) ? source.publicEvidence.length : 0;

    return (
        looksLikeContentUrl(normalized) ||
        String(source?.ogType || "").toLowerCase() === "article" ||
        articleCount > 0 ||
        postCount > 0 ||
        visibleLength >= 500 ||
        evidenceCount >= 4
    );
}

function scoreWebsitePostSource(source = {}, rootUrl = "") {
    const url = source?.sourceUrl || source?.canonicalUrl || "";
    const visibleText = String(source?.visibleText || "");
    const evidenceText = `${source?.title || ""} ${source?.description || ""} ${visibleText}`;
    const classification = classifyWebsitePage(source);
    let score = classification.categoryPriority;

    if (isSameHost(url, rootUrl)) score += 20;
    if (source?.sourceRole === "external_public_web" || source?.discoveryOrigin === "public_web_search") score += 55;
    if (looksLikeContentUrl(url)) score += 8; // Useful discovery hint, not a blanket blog preference.
    if (visibleText.length >= 2500) score += 35;
    else if (visibleText.length >= 1200) score += 25;
    else if (visibleText.length >= 700) score += 15;
    else if (visibleText.length >= 500) score += 8;

    if (/\b(202[0-9]|19[89][0-9])\b/.test(evidenceText)) score += 8;
    if (/\b(\d+(?:[.,]\d+)?\s?(?:%|million|billion|crore|lakh|thousand|users?|customers?|clients?|employees?|projects?))\b/i.test(evidenceText)) score += 12;
    if (/\b(delivered|deployed|launched|implemented|renewed|retained|audited|certified|filed|acquired|partnered|shipped)\b/i.test(evidenceText)) score += 10;
    if (Array.isArray(source?.headings)) score += Math.min(8, source.headings.length);
    if (isLegalUrl(url)) score -= 500;

    return score;
}

function filterWebsiteEvidenceSources(sources = [], rootUrl = "") {
    // Failed, blocked, login, and platform-error responses are not evidence.
    // A failed secondary page is omitted without failing an otherwise usable
    // primary website investigation.
    const usableSources = (Array.isArray(sources) ? sources : [])
        .filter(source => !source?.fetchFailure);
    const deduped = dedupeSources(usableSources);
    const rootNormalized = normalizeUrl(rootUrl);
    const reviewCandidates = deduped
        .filter(source => source?.sourceRole === "independent_customer_review")
        .sort((a, b) => String(b?.reviewDate || "").localeCompare(String(a?.reviewDate || "")));
    const reviewSources = [];
    const reviewCounts = {};
    for (const source of reviewCandidates) {
        const platform = String(source?.reviewPlatform || source?.sourcePlatform || "unknown").toLowerCase();
        if (!INDEPENDENT_REVIEW_PLATFORMS.some(item => item.id === platform)) continue;
        reviewCounts[platform] = reviewCounts[platform] || 0;
        if (reviewCounts[platform] >= INDEPENDENT_REVIEW_TARGET_PER_PLATFORM) continue;
        reviewSources.push(source);
        reviewCounts[platform]++;
        if (reviewSources.length >= MAX_INDEPENDENT_REVIEW_SOURCES) break;
    }

    const classifySource = source => ({
        ...source,
        ...classifyWebsitePage(source),
        investigationRelevanceScore: scoreWebsitePostSource(source, rootUrl)
    });

    const rootSourceRaw = deduped.find(source => {
        const requestedUrl = normalizeUrl(source?.requestedUrl || "");
        const sourceUrl = normalizeUrl(source?.sourceUrl || source?.canonicalUrl || "");
        const status = Number(source?.status || 0);
        const isSubmittedRoot = requestedUrl === rootNormalized || sourceUrl === rootNormalized;
        return isSubmittedRoot && status >= 200 && status < 300;
    }) || null;
    const rootSource = rootSourceRaw ? classifySource(rootSourceRaw) : null;

    // External public-web pages follow the user's two-rule filtration:
    // (1) unrelated to the investigated subject, or (2) duplicate information
    // already present on the submitted first-party website. Domain difference
    // is never a rejection reason. Search hits were already relevance-screened;
    // repeat a content-level identity check on fetched pages before retaining.
    const allWebsiteSources = deduped.filter(source =>
        (source?.sourcePlatform || source?.platform || detectPlatform(source?.sourceUrl || "")) === "website"
    );
    const externalCandidates = allWebsiteSources
        .filter(source => source?.sourceRole === "external_public_web" || source?.discoveryOrigin === "public_web_search")
        .filter(source => {
            const { identity, terms } = getSearchRelevanceTerms(rootSource || {}, rootUrl);
            const haystack = `${source?.title || ""} ${source?.description || ""} ${source?.visibleText || ""} ${source?.sourceUrl || ""}`.toLowerCase();
            const matched = terms.filter(term => haystack.includes(term));
            const relevant = !!identity.subject && (haystack.includes(identity.subject.toLowerCase()) || matched.length >= Math.min(2, terms.length));
            if (!relevant) console.log("PCF_EXTERNAL_SOURCE_FILTERED_UNRELATED", JSON.stringify({ url: source?.sourceUrl || null, subject: identity.subject || null }));
            return relevant;
        })
        .map(source => ({ source: classifySource(source), score: scoreWebsitePostSource(source, rootUrl) }));

    // First-party internal pages retain the existing coverage-based selection.
    const firstPartyCandidates = allWebsiteSources
        .filter(source => source?.sourceRole !== "external_public_web" && source?.discoveryOrigin !== "public_web_search")
        .filter(source => isWebsitePostSource(source, rootUrl))
        .map(source => ({ source: classifySource(source), score: scoreWebsitePostSource(source, rootUrl) }))
        .sort((a, b) => b.score - a.score);
    const websitePostCandidates = [...externalCandidates, ...firstPartyCandidates];

    const selectByCategoryAndScore = (candidates, limit) => {
        const selected = [];
        const selectedUrls = new Set();
        const categoryWinners = new Map();
        for (const candidate of candidates) {
            const category = candidate.source.pageCategory || "general_company_information";
            const current = categoryWinners.get(category);
            if (!current || candidate.score > current.score) categoryWinners.set(category, candidate);
        }
        const categoryOrder = [...categoryWinners.values()].sort((a, b) => b.score - a.score);
        for (const candidate of categoryOrder) {
            const url = normalizeUrl(candidate.source?.sourceUrl || candidate.source?.canonicalUrl || "");
            if (!url || selectedUrls.has(url) || selected.length >= limit) continue;
            selected.push(candidate.source);
            selectedUrls.add(url);
        }
        for (const candidate of candidates) {
            const url = normalizeUrl(candidate.source?.sourceUrl || candidate.source?.canonicalUrl || "");
            if (!url || selectedUrls.has(url) || selected.length >= limit) continue;
            selected.push(candidate.source);
            selectedUrls.add(url);
        }
        return selected;
    };

    // Reserve room for public-web discoveries. The website's own pages remain
    // included, but a large first-party sitemap cannot crowd out all external
    // evidence. External domains are not automatically treated as independent;
    // their relationship is marked unverified for downstream analysis.
    // Reserve up to 9 actual review records within the same 50-source
    // website/evidence allowance. If fewer reviews were collected, unused
    // capacity returns to the website-page pool.
    const availableAfterRoot = Math.max(0, MAX_SOURCES - (rootSource ? 1 : 0) - reviewSources.length);
    const selectedExternalSources = externalCandidates
        .slice(0, Math.min(MAX_EXTERNAL_EVIDENCE_SOURCES, availableAfterRoot))
        .map(candidate => candidate.source);
    const firstPartyLimit = Math.max(0, availableAfterRoot - selectedExternalSources.length);
    const selectedFirstPartySources = selectByCategoryAndScore(firstPartyCandidates, firstPartyLimit);
    const selected = [...selectedExternalSources, ...selectedFirstPartySources];

    // The root page is retained separately; external sources receive reserved
    // capacity before the remaining slots are allocated to same-host pages.
    const selectedWebsiteSources = [
        ...(rootSource ? [rootSource] : []),
        ...selected
    ];

    // Preserve explicit non-website source objects exactly as received.
    const nonWebsiteSources = deduped.filter(source => {
        if (source?.sourceRole === "independent_customer_review") return false;
        const platform = source?.sourcePlatform || source?.platform || detectPlatform(source?.sourceUrl || "");
        return platform !== "website";
    });

    // Review records are placed inside (not on top of) the website's 50-source
    // selection allowance. Existing social/profile sources remain preserved.
    const finalSelected = dedupeSources([...selectedWebsiteSources, ...nonWebsiteSources, ...reviewSources]);
    const categoryCounts = finalSelected
        .filter(source => (source?.sourcePlatform || source?.platform || detectPlatform(source?.sourceUrl || "")) === "website")
        .reduce((counts, source) => {
            const category = source.pageCategory || "general_company_information";
            counts[category] = (counts[category] || 0) + 1;
            return counts;
        }, {});

    return {
        sources: finalSelected,
        originalSourceCount: deduped.length,
        websitePostCandidateCount: websitePostCandidates.length,
        websitePostSelectedCount: selected.length,
        externalWebSourceCount: selectedExternalSources.length,
        firstPartyWebsiteSourceCount: selectedFirstPartySources.length + (rootSource ? 1 : 0),
        filteredSourceCount: finalSelected.length,
        filteredOutSourceCount: Math.max(0, deduped.length - finalSelected.length),
        filteredSourceUrls: finalSelected.map(source => source?.sourceUrl).filter(Boolean),
        websitePageCategoryCounts: categoryCounts,
        independentReviewSourceCount: reviewSources.length,
        independentReviewCountsByPlatform: reviewCounts,
        independentReviewSources: reviewSources,
        discoveredSocialLinks: unique(
            deduped.flatMap(source => Array.isArray(source?.socialLinks) ? source.socialLinks : []),
            MAX_SOCIAL_LINKS,
            rootUrl
        )
    };
}

function dedupeSources(sources = []) {
    const map = new Map();

    for (const source of sources) {
        const isReview = source?.sourceRole === "independent_customer_review";
        const key = isReview
            ? `review:${source?.reviewPlatform || source?.sourcePlatform || "unknown"}:${source?.reviewId || source?.reviewFingerprint || normalizeUrl(source?.sourceUrl || "")}`
            : (normalizeUrl(source?.canonicalUrl || source?.sourceUrl || "") || source?.sourceUrl || "");
        if (!key) continue;

        const existing = map.get(key);
        if (!existing) {
            map.set(key, source);
            continue;
        }

        const existingLength = Number(existing?.contentLength || existing?.visibleText?.length || 0);
        const currentLength = Number(source?.contentLength || source?.visibleText?.length || 0);

        if (currentLength > existingLength) {
            map.set(key, source);
        }
    }

    return [...map.values()];
}

function buildSource({ url, response, html }) {
    const sourceUrl = response?.url || url;
    const platform = detectPlatform(sourceUrl);
    const title = extractTitle(html) || extractMeta(html, "og:title") || null;
    const description = extractMeta(html, "description") || extractMeta(html, "og:description") || null;
    const visibleText = extractText(html);
    const socialLinks = unique(
[
    ...extractSocialLinks(html, sourceUrl),
    ...extractJsonLdSocialLinks(html, sourceUrl)
],
MAX_SOCIAL_LINKS
);
    const links = extractHrefLinks(html, sourceUrl);
    const linkTexts = extractAnchorLinkTexts(html, sourceUrl);
    const headings = extractHeadings(html);
    const structured = extractPlatformEvidence(html, sourceUrl, platform);
    const contentCandidates = extractContentCandidates(html, sourceUrl);

    const articles = [...structured.articles];
    if (
        articles.length === 0 &&
        looksLikeContentUrl(sourceUrl) &&
        visibleText.length >= 500
    ) {
        articles.push({
            title: title || null,
            description: visibleText.slice(0, 2200),
            url: sourceUrl,
            author: structured.author || null,
            publishedAt: structured.publishedAt || null,
            sourceType: "fetched-content-page"
        });
    }

    const pageEvidence = [];

    if (title) {
        pageEvidence.push({
            type: "page-title",
            sourceUrl,
            value: cleanText(title, 500)
        });
    }

    if (description) {
        pageEvidence.push({
            type: "description",
            sourceUrl,
            value: cleanText(description, 800)
        });
    }

    if (headings.length) {
        pageEvidence.push({
            type: "headings",
            sourceUrl,
            value: headings.slice(0, 20)
        });
    }

    if (visibleText.length >= 180) {
        pageEvidence.push({
            type: "page-content",
            sourceUrl,
            value: visibleText.slice(0, 6000)
        });
    }

    for (const candidate of contentCandidates.slice(0, 20)) {
        pageEvidence.push({
            type: candidate.sourceType,
            sourceUrl: candidate.url || sourceUrl,
            value: candidate.description || candidate.title || ""
        });
    }
    return {
        requestedUrl: normalizeUrl(url) || url,
        sourceUrl,
        finalUrl: sourceUrl,
        redirected: !!response?.redirected || normalizeUrl(sourceUrl) !== normalizeUrl(url),
        canonicalUrl: structured.canonicalUrl || extractCanonical(html, sourceUrl),
        platform,
        sourcePlatform: platform,
        status: response?.status ?? null,
        statusText: response?.statusText || null,
        title,
        description,
        visibleText,
        socialLinks,
        links,
        linkTexts,
        headings,
        posts: structured.posts,
        articles: articles.slice(0, MAX_ARTICLES),
        author: structured.author,
        publishedAt: structured.publishedAt,
        ogTitle: structured.ogTitle,
        ogType: structured.ogType,
        publicEvidence: pageEvidence.slice(0, MAX_EVIDENCE),
        contentCandidates: contentCandidates.slice(0, MAX_CONTENT_LINKS),
        contentLength: visibleText.length,
        fetchTimestamp: new Date().toISOString()
    };
}

function buildCollectionFailure({
    requestedUrl = "",
    finalUrl = "",
    platform = "website",
    status = 0,
    reasonCode = "PRIMARY_SOURCE_UNAVAILABLE",
    technicalDetail = "The primary public source could not be collected."
} = {}) {
    return {
        code: "PRIMARY_SOURCE_COLLECTION_FAILED",
        stage: "public_content_fetch",
        reasonCode,
        requestedUrl: normalizeUrl(requestedUrl) || requestedUrl || null,
        finalUrl: normalizeUrl(finalUrl) || finalUrl || null,
        platform: platform || "website",
        httpStatus: Number(status) || null,
        technicalDetail: String(technicalDetail || "Primary public source unavailable.").slice(0, 700),
        retryable: [408, 425, 429, 500, 502, 503, 504].includes(Number(status)) || reasonCode === "FETCH_TIMEOUT"
    };
}

function detectPageCollectionFailure({ requestedUrl = "", response = null, source = null, fetchError = null } = {}) {
    const finalUrl = normalizeUrl(response?.url || source?.finalUrl || source?.sourceUrl || requestedUrl) || requestedUrl;
    const platform = source?.platform || source?.sourcePlatform || "website";
    const status = Number(response?.status ?? source?.status ?? 0);

    if (fetchError) {
        const aborted = fetchError?.name === "AbortError";
        return buildCollectionFailure({
            requestedUrl,
            finalUrl,
            platform,
            status: 0,
            reasonCode: aborted ? "FETCH_TIMEOUT" : "FETCH_REQUEST_FAILED",
            technicalDetail: aborted
                ? "The request timed out before the primary page content could be retrieved."
                : (fetchError?.message || "The primary page request failed.")
        });
    }

    if (status >= 400) {
        const reasonCode = status === 401 || status === 403
            ? "ACCESS_RESTRICTED"
            : status === 404
                ? "PRIMARY_URL_NOT_FOUND"
                : status === 429
                    ? "RATE_LIMITED"
                    : status >= 500
                        ? "PLATFORM_SERVER_ERROR"
                        : "HTTP_ERROR";
        return buildCollectionFailure({
            requestedUrl,
            finalUrl,
            platform,
            status,
            reasonCode,
            technicalDetail: `The primary URL returned HTTP ${status}${response?.statusText ? ` ${response.statusText}` : ""}.`
        });
    }

    let finalPath = "";
    try { finalPath = new URL(finalUrl).pathname.toLowerCase(); } catch {}
    if (/\/(?:login|log-in|signin|sign-in|checkpoint|auth)(?:\/|$)/i.test(finalPath)) {
        return buildCollectionFailure({
            requestedUrl,
            finalUrl,
            platform,
            status,
            reasonCode: "LOGIN_REDIRECT",
            technicalDetail: `The requested URL resolved to an authentication page (${finalUrl}). Public page content was not returned.`
        });
    }

    const title = String(source?.title || "").trim();
    const visibleText = String(source?.visibleText || "").replace(/\s+/g, " ").trim();
    const description = String(source?.description || "").trim();
    const pageText = `${title} ${description} ${visibleText}`.toLowerCase();
    const explicitErrorPatterns = [
        /sorry[, ]+something went wrong/i,
        /we(?:'|’)re working on getting this fixed/i,
        /access denied/i,
        /request blocked/i,
        /temporarily unavailable/i,
        /service unavailable/i,
        /verify (?:that )?you are human/i,
        /checking your browser/i,
        /unusual traffic/i,
        /this page isn(?:'|’)t available/i,
        /content isn(?:'|’)t available/i,
        /please log in to continue/i,
        /you must log in to view/i
    ];
    const matchedError = explicitErrorPatterns.find(pattern => pattern.test(pageText));
    const errorTitle = /^(error|access denied|request blocked|page unavailable|service unavailable|robot check|captcha)$/i.test(title);
    const strongAccessChallengePatterns = [
        /robot check/i,
        /to discuss automated access to amazon/i,
        /automated access to amazon/i,
        /enter the characters you see below/i,
        /type the characters you see in this image/i,
        /we just need to make sure you(?:'|’)re not a robot/i,
        /verify (?:that )?you(?:'|’)re not a robot/i,
        /complete the security check/i,
        /human verification required/i,
        /your request has been blocked/i,
        /attention required[!|: ]+cloudflare/i,
        /checking your browser before accessing/i,
        /enable javascript and cookies to continue/i
    ];
    const matchedAccessChallenge = strongAccessChallengePatterns.find(pattern => pattern.test(pageText));

    if (matchedAccessChallenge) {
        return buildCollectionFailure({
            requestedUrl,
            finalUrl,
            platform,
            status,
            reasonCode: "ACCESS_RESTRICTED",
            technicalDetail: `The response appears to be an automated-access, CAPTCHA, or security-challenge page rather than the requested public content: ${visibleText.slice(0, 320) || title}`
        });
    }

    if (matchedError && (visibleText.length < 2400 || errorTitle || /facebook\.com|linkedin\.com|x\.com|twitter\.com/i.test(finalUrl))) {
        return buildCollectionFailure({
            requestedUrl,
            finalUrl,
            platform,
            status,
            reasonCode: "PLATFORM_ERROR_PAGE",
            technicalDetail: `The response contained a platform-generated error or access-interruption page: ${visibleText.slice(0, 260) || title || "No page content"}`
        });
    }

    if (errorTitle && visibleText.length < 900 && description.length < 120) {
        return buildCollectionFailure({
            requestedUrl,
            finalUrl,
            platform,
            status,
            reasonCode: "GENERIC_ERROR_PAGE",
            technicalDetail: `The primary page title was "${title}" and the returned page contained too little substantive content to investigate.`
        });
    }

    const meaningfulContentChars = visibleText.length + description.length +
        (Array.isArray(source?.headings) ? source.headings.join(" ").length : 0) +
        (Array.isArray(source?.posts) ? source.posts.reduce((sum, item) => sum + String(item?.text || item?.description || item?.title || "").length, 0) : 0) +
        (Array.isArray(source?.articles) ? source.articles.reduce((sum, item) => sum + String(item?.text || item?.description || item?.title || "").length, 0) : 0);

    if (meaningfulContentChars < 35) {
        return buildCollectionFailure({
            requestedUrl,
            finalUrl,
            platform,
            status,
            reasonCode: "NO_USABLE_PUBLIC_CONTENT",
            technicalDetail: "The request returned a page, but no substantive public text, description, headings, or useful links could be extracted."
        });
    }

    return null;
}

function extractPlatformEvidence(html = "", url = "", platform = "") {
    const structured = extractStructuredContent(html, url);
    const heuristicArticles = extractArticleBlocks(html, url);

    const articles = [...structured.articles];
    const articleFingerprints = new Set(
        articles.map(item => JSON.stringify(item))
    );

    for (const item of heuristicArticles) {
        const fingerprint = JSON.stringify(item);
        if (articleFingerprints.has(fingerprint)) continue;
        articleFingerprints.add(fingerprint);
        articles.push(item);
        if (articles.length >= MAX_ARTICLES) break;
    }

    const evidence = [];
    const title = extractTitle(html);
    const description = extractMeta(html, "description") || extractMeta(html, "og:description");
    const ogTitle = extractMeta(html, "og:title");
    const ogType = extractMeta(html, "og:type");
    const author = extractAuthor(html);
    const publishedAt = extractDate(html);
    const visibleText = extractText(html);

    const addEvidence = (type, value, sourceUrl = url) => {
        const clean = Array.isArray(value)
            ? value.map(item => cleanText(item, 240)).filter(Boolean)
            : cleanText(value, 2000);

        if (!clean || (Array.isArray(clean) && clean.length === 0)) return;

        evidence.push({
            type,
            sourceUrl,
            value: clean
        });
    };

    addEvidence("page-title", title || ogTitle);
    addEvidence("description", description);
    addEvidence("author", author);
    addEvidence("published-at", publishedAt);
    addEvidence("platform", platform);

    if (visibleText.length >= 180) {
        addEvidence("page-content", visibleText.slice(0, 6000));
    }

    addEvidence(
        "headings",
        extractHeadings(html).slice(0, 20)
    );

    for (const article of articles.slice(0, 20)) {
        addEvidence(
            "article",
            article.description || article.title || "",
            article.url || url
        );
    }

    for (const post of structured.posts.slice(0, 20)) {
        addEvidence(
            "post",
            post.description || post.title || "",
            post.url || url
        );
    }

    return {
        canonicalUrl: extractCanonical(html, url),
        author: author || null,
        publishedAt: publishedAt || null,
        ogTitle: ogTitle || null,
        ogType: ogType || null,
        posts: structured.posts.slice(0, MAX_POSTS),
        articles: articles.slice(0, MAX_ARTICLES),
        evidence: evidence.slice(0, MAX_EVIDENCE)
    };
}

async function fetchWithTimeout(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        return await fetch(url, {
            ...options,
            signal: controller.signal
        });
    } finally {
        clearTimeout(timer);
    }
}

// ------------------------------------------------------------
// PUBLIC-WEB SEARCH DISCOVERY
// Search-engine hits are discovery leads, never evidence by
// themselves. PCF fetches the original public page before it is
// added to the evidence package.
// ------------------------------------------------------------
const PCF_WEB_SEARCH_ENABLED = String(process.env.PCF_WEB_SEARCH_ENABLED || "true").toLowerCase() !== "false";
const MAX_WEB_SEARCH_QUERIES = 4;
const MAX_WEB_SEARCH_RESULTS_PER_QUERY = 8;
const MAX_WEB_SEARCH_CANDIDATES = 24;
const MAX_EXTERNAL_EVIDENCE_FETCHES = 12;
const MAX_EXTERNAL_EVIDENCE_SOURCES = 12;
// Independent customer-review discovery is platform-native. The general
// Google/Bing/DuckDuckGo website-evidence discovery above remains unchanged.
// These ten platforms are evaluated at runtime; at most three platforms that
// are publicly accessible AND yield target-matched review records are selected.
const INDEPENDENT_REVIEW_TARGET_PER_PLATFORM = 3;
const MAX_REVIEW_SEARCH_HITS_PER_PLATFORM = 8;
const MAX_REVIEW_PAGES_FETCHED_PER_PLATFORM = 2;
const MAX_INDEPENDENT_REVIEW_SOURCES = 9;
const MAX_ACTIVE_REVIEW_PLATFORMS = 3;
const REVIEW_PAGE_TIMEOUT_MS = 7000;
const REVIEW_FETCH_CONCURRENCY = 6;
const REVIEW_DISCOVERY_TIMEOUT_MS = 7000;
const INDEPENDENT_REVIEW_PLATFORMS = [
    { id: "g2", host: "g2.com", discoveryMode: "search", searchUrl: q => `https://www.g2.com/search?query=${encodeURIComponent(q)}`, urlPattern: /\/products\/[^/?#]+\/reviews?(?:[/?#]|$)/i },
    { id: "capterra", host: "capterra.com", discoveryMode: "search", searchUrl: q => `https://www.capterra.com/search/?query=${encodeURIComponent(q)}`, urlPattern: /\/(?:p\/[^/?#]+(?:\/[^/?#]+)?|software\/[^/?#]+(?:\/reviews?)?)[^?#]*/i },
    { id: "trustradius", host: "trustradius.com", discoveryMode: "search", searchUrl: q => `https://www.trustradius.com/search?query=${encodeURIComponent(q)}`, urlPattern: /\/(?:products\/[^/?#]+\/reviews?|reviews\/)[^?#]*/i },
    { id: "gartner_peer_insights", host: "gartner.com", discoveryMode: "vendor_directory", directoryUrl: "https://www.gartner.com/reviews/vendors?all=true", urlPattern: /\/reviews\/(?:vendor|product)\/[^?#]+/i },
    { id: "peerspot", host: "peerspot.com", discoveryMode: "product_directory", directoryUrl: "https://www.peerspot.com/products", urlPattern: /\/products\/[^/?#]+(?:-reviews|\/reviews?)(?:[/?#]|$)/i },
    { id: "getapp", host: "getapp.com", discoveryMode: "search", searchUrl: q => `https://www.getapp.com/search/?q=${encodeURIComponent(q)}`, urlPattern: /(?:\/software\/[^/?#]+|\/[^/?#]+\/a\/[^/?#]+)(?:\/reviews?)?(?:[/?#]|$)/i },
    { id: "software_advice", host: "softwareadvice.com", discoveryMode: "search", searchUrl: q => `https://www.softwareadvice.com/search/?q=${encodeURIComponent(q)}`, urlPattern: /(?:\/software\/[^/?#]+|\/[^/?#]+\/a\/[^/?#]+)(?:\/reviews?)?(?:[/?#]|$)/i },
    { id: "trustpilot", host: "trustpilot.com", discoveryMode: "company_domain", urlPattern: /\/review\/[^/?#]+(?:[/?#]|$)/i },
    { id: "product_hunt", host: "producthunt.com", discoveryMode: "search", searchUrl: q => `https://www.producthunt.com/search?q=${encodeURIComponent(q)}`, urlPattern: /\/products\/[^/?#]+(?:\/reviews?)?(?:[/?#]|$)/i },
    { id: "sourceforge", host: "sourceforge.net", discoveryMode: "search", searchUrl: q => `https://sourceforge.net/software/?q=${encodeURIComponent(q)}`, urlPattern: /\/software\/product\/[^/?#]+(?:\/reviews?)?(?:[/?#]|$)/i }
];
const SEARCH_TIMEOUT_MS = 6500;
const EXTERNAL_PAGE_TIMEOUT_MS = 9000;
const EXTERNAL_FETCH_CONCURRENCY = 4;

const SEARCH_SOCIAL_HOSTS = /(^|\.)(?:linkedin\.com|facebook\.com|instagram\.com|x\.com|twitter\.com|youtube\.com|youtu\.be|reddit\.com|threads\.net|tiktok\.com|pinterest\.com|github\.com|gitlab\.com|medium\.com|substack\.com|quora\.com|dev\.to|hashnode\.com)$/i;
const SEARCH_ENGINE_HOSTS = /(^|\.)(?:google\.[a-z.]+|bing\.com|duckduckgo\.com|search\.brave\.com)$/i;

function htmlToPlainText(value = "") {
    return decodeHtml(String(value || "")
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")).trim();
}

function getHtmlAttribute(tag = "", name = "") {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = String(tag).match(new RegExp(`\\b${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
    return decodeHtml(match ? (match[1] || match[2] || match[3] || "") : "");
}

function unwrapSearchRedirect(rawUrl = "") {
    const candidate = decodeHtml(String(rawUrl || "").replace(/&amp;/g, "&")).trim();
    if (!candidate) return "";
    try {
        const parsed = new URL(candidate, "https://www.google.com");
        const host = parsed.hostname.toLowerCase();
        if (host.includes("duckduckgo.com")) {
            const target = parsed.searchParams.get("uddg") || parsed.searchParams.get("url");
            if (target) return normalizeUrl(target);
        }
        if (host === "google.com" || host.endsWith(".google.com") || host.startsWith("google.")) {
            if (parsed.pathname === "/url") {
                const target = parsed.searchParams.get("q") || parsed.searchParams.get("url");
                if (target) return normalizeUrl(target);
            }
        }
        if (host === "bing.com" || host.endsWith(".bing.com")) {
            const encoded = parsed.searchParams.get("u") || "";
            if (encoded.startsWith("a1")) {
                try {
                    const decoded = Buffer.from(encoded.slice(2), "base64").toString("utf8");
                    if (/^https?:\/\//i.test(decoded)) return normalizeUrl(decoded);
                } catch {}
            }
        }
        return normalizeUrl(parsed.toString());
    } catch {
        return normalizeUrl(candidate);
    }
}

function parseHtmlSearchResults(engine, html = "", query = "") {
    const results = [];
    const add = (rawUrl, title, snippet = "") => {
        const url = unwrapSearchRedirect(rawUrl);
        if (!url || !title) return;
        let host = "";
        try { host = new URL(url).hostname.toLowerCase(); } catch { return; }
        if (SEARCH_ENGINE_HOSTS.test(host)) return;
        if (!/^https?:$/.test(new URL(url).protocol)) return;
        if (results.some(item => item.url === url)) return;
        results.push({
            url,
            title: htmlToPlainText(title).slice(0, 400),
            snippet: htmlToPlainText(snippet).slice(0, 900),
            query,
            provider: engine,
            publishedAt: null
        });
    };

    if (engine === "duckduckgo") {
        const anchors = String(html).match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
        for (const anchor of anchors) {
            if (!/class\s*=\s*["'][^"']*result__a/i.test(anchor)) continue;
            const tag = anchor.match(/^<a\b[^>]*>/i)?.[0] || "";
            const href = getHtmlAttribute(tag, "href");
            const title = anchor.replace(/^<a\b[^>]*>/i, "").replace(/<\/a>$/i, "");
            add(href, title, "");
            if (results.length >= MAX_WEB_SEARCH_RESULTS_PER_QUERY) break;
        }
        // DDG snippets are separate sibling elements; retain them only as
        // discovery metadata, not as collected evidence.
        const snippets = String(html).match(/<a\b[^>]*class=["'][^"']*result__snippet[^"']*["'][^>]*>[\s\S]*?<\/a>/gi) || [];
        for (let i = 0; i < Math.min(results.length, snippets.length); i++) {
            results[i].snippet = htmlToPlainText(snippets[i]).slice(0, 900);
        }
    } else if (engine === "bing") {
        const blocks = String(html).match(/<li\b[^>]*class=["'][^"']*b_algo[^"']*["'][^>]*>[\s\S]*?<\/li>/gi) || [];
        for (const block of blocks) {
            const anchor = block.match(/<a\b[^>]*>[\s\S]*?<\/a>/i)?.[0] || "";
            const tag = anchor.match(/^<a\b[^>]*>/i)?.[0] || "";
            const href = getHtmlAttribute(tag, "href");
            const title = anchor.replace(/^<a\b[^>]*>/i, "").replace(/<\/a>$/i, "");
            const snippet = block.match(/<p\b[^>]*>[\s\S]*?<\/p>/i)?.[0] || "";
            add(href, title, snippet);
            if (results.length >= MAX_WEB_SEARCH_RESULTS_PER_QUERY) break;
        }
    } else if (engine === "google") {
        const anchors = String(html).match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
        for (const anchor of anchors) {
            if (!/<h3\b/i.test(anchor)) continue;
            const tag = anchor.match(/^<a\b[^>]*>/i)?.[0] || "";
            const href = getHtmlAttribute(tag, "href");
            const title = anchor.match(/<h3\b[^>]*>[\s\S]*?<\/h3>/i)?.[0] || anchor;
            add(href, title, "");
            if (results.length >= MAX_WEB_SEARCH_RESULTS_PER_QUERY) break;
        }
    }
    return results;
}

function derivePublicSubject(rootSource = {}, rootUrl = "") {
    const title = htmlToPlainText(rootSource?.title || rootSource?.ogTitle || "");
    const firstSegment = title.split(/\s+[|–—:]\s+|\s+-\s+/)[0].trim();
    const firstHeading = htmlToPlainText(Array.isArray(rootSource?.headings) ? rootSource.headings[0] || "" : "");
    let hostLabel = "";
    let host = "";
    try {
        host = new URL(rootUrl).hostname.replace(/^www\./i, "").toLowerCase();
        hostLabel = host.split(".")[0].replace(/[-_]+/g, " ").trim();
    } catch {}
    const generic = /^(home|homepage|welcome|official website|website|index|landing page|untitled)$/i;
    const cleanCandidate = value => String(value || "")
        .replace(/^(?:welcome to|the official (?:website|site) of|official website of)\s+/i, "")
        .replace(/\s+(?:official website|official site|home page|homepage)$/i, "")
        .trim();
    const candidates = [firstSegment, firstHeading, hostLabel].map(cleanCandidate);
    const subject = candidates.find(value => value && value.length >= 2 && value.length <= 90 && !generic.test(value)) || hostLabel;
    return { subject: subject.slice(0, 90), host, hostLabel };
}

function buildPublicWebSearchQueries(rootSource = {}, rootUrl = "") {
    const identity = derivePublicSubject(rootSource, rootUrl);
    if (!identity.subject) return [];
    const subject = identity.subject.replace(/["\\]/g, " ").trim();
    const host = identity.host;
    const hostClause = host ? ` -site:${host}` : "";
    const queries = [
        `"${subject}"${hostClause}`,
        `"${subject}" (customer OR client OR partner OR "case study")${hostClause}`,
        `"${subject}" (news OR media OR interview OR "press release")${hostClause}`,
        `"${subject}" (funding OR revenue OR financial OR filing OR lawsuit OR complaint OR regulatory)${hostClause}`
    ];
    return [...new Set(queries.map(q => q.trim()))].slice(0, MAX_WEB_SEARCH_QUERIES);
}

function getSearchRelevanceTerms(rootSource = {}, rootUrl = "") {
    const identity = derivePublicSubject(rootSource, rootUrl);
    const terms = String(identity.subject || "").toLowerCase().split(/[^a-z0-9]+/i)
        .filter(term => term.length >= 3);
    if (identity.hostLabel) {
        for (const term of identity.hostLabel.toLowerCase().split(/[^a-z0-9]+/i)) {
            if (term.length >= 3 && !terms.includes(term)) terms.push(term);
        }
    }
    return { identity, terms: [...new Set(terms)] };
}

function normalizeSearchHit(hit = {}, provider = "unknown", query = "") {
    const url = unwrapSearchRedirect(hit.url || hit.link || hit.href || "");
    if (!url) return null;
    let parsed;
    try { parsed = new URL(url); } catch { return null; }
    const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
    if (SEARCH_ENGINE_HOSTS.test(host) || SEARCH_SOCIAL_HOSTS.test(host)) return null;
    if (/\.(?:css|js|mjs|map|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|mp4|mp3|wav|zip|rar|7z|pdf)(?:$|\?)/i.test(url)) return null;
    return {
        url,
        title: htmlToPlainText(hit.title || "").slice(0, 400),
        snippet: htmlToPlainText(hit.snippet || hit.description || "").slice(0, 900),
        query,
        provider,
        publishedAt: hit.publishedAt || hit.page_age || hit.date || null
    };
}

function isRelevantSearchHit(hit, rootSource, rootUrl) {
    const { identity, terms } = getSearchRelevanceTerms(rootSource, rootUrl);
    const haystack = `${hit?.title || ""} ${hit?.snippet || ""} ${hit?.url || ""}`.toLowerCase();
    const matched = terms.filter(term => haystack.includes(term));
    if (!matched.length) return false;
    if (terms.length >= 2 && matched.length === 1 && matched[0].length < 5) return false;
    try {
        const hitHost = new URL(hit.url).hostname.replace(/^www\./i, "").toLowerCase();
        if (identity.host && (hitHost === identity.host || hitHost.endsWith(`.${identity.host}`))) return false;
    } catch { return false; }
    return true;
}

async function searchWithDuckDuckGo(query) {
    const endpoint = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const response = await fetchWithTimeout(endpoint, {
        method: "GET",
        redirect: "follow",
        headers: {
            "User-Agent": "Mozilla/5.0 (compatible; TruthLoopPublicEvidence/1.0; +https://truthloop.in)",
            "Accept": "text/html,application/xhtml+xml",
            "Accept-Language": "en-US,en;q=0.8"
        }
    }, SEARCH_TIMEOUT_MS);
    if (!response.ok) throw new Error(`HTTP_${response.status}`);
    return parseHtmlSearchResults("duckduckgo", await response.text(), query);
}

async function searchWithBingHtml(query) {
    const endpoint = `https://www.bing.com/search?q=${encodeURIComponent(query)}&count=10`;
    const response = await fetchWithTimeout(endpoint, {
        method: "GET",
        redirect: "follow",
        headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml",
            "Accept-Language": "en-US,en;q=0.8"
        }
    }, SEARCH_TIMEOUT_MS);
    if (!response.ok) throw new Error(`HTTP_${response.status}`);
    return parseHtmlSearchResults("bing", await response.text(), query);
}

async function searchWithGoogleHtml(query) {
    const endpoint = `https://www.google.com/search?q=${encodeURIComponent(query)}&num=10`;
    const response = await fetchWithTimeout(endpoint, {
        method: "GET",
        redirect: "follow",
        headers: {
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml",
            "Accept-Language": "en-US,en;q=0.8"
        }
    }, SEARCH_TIMEOUT_MS);
    if (!response.ok) throw new Error(`HTTP_${response.status}`);
    return parseHtmlSearchResults("google", await response.text(), query);
}

async function searchWithBraveApi(query) {
    const token = process.env.BRAVE_SEARCH_API_KEY || "";
    if (!token) return [];
    const country = String(process.env.PCF_SEARCH_COUNTRY || "").trim().toUpperCase();
    const countryParam = /^[A-Z]{2}$/.test(country) ? `&country=${encodeURIComponent(country)}` : "";
    const endpoint = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=8&search_lang=en${countryParam}`;
    const response = await fetchWithTimeout(endpoint, {
        method: "GET",
        headers: {
            "Accept": "application/json",
            "X-Subscription-Token": token
        }
    }, SEARCH_TIMEOUT_MS);
    if (!response.ok) throw new Error(`HTTP_${response.status}`);
    const payload = await response.json();
    return (payload?.web?.results || []).map(item => normalizeSearchHit({
        url: item.url,
        title: item.title,
        snippet: item.description,
        publishedAt: item.page_age || null
    }, "brave_api", query)).filter(Boolean);
}

async function searchWithGoogleCse(query) {
    const key = process.env.GOOGLE_CSE_API_KEY || "";
    const cx = process.env.GOOGLE_CSE_CX || "";
    if (!key || !cx) return [];
    const endpoint = `https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(key)}&cx=${encodeURIComponent(cx)}&q=${encodeURIComponent(query)}&num=8`;
    const response = await fetchWithTimeout(endpoint, { method: "GET", headers: { "Accept": "application/json" } }, SEARCH_TIMEOUT_MS);
    if (!response.ok) throw new Error(`HTTP_${response.status}`);
    const payload = await response.json();
    return (payload?.items || []).map(item => normalizeSearchHit({
        url: item.link,
        title: item.title,
        snippet: item.snippet
    }, "google_cse_api", query)).filter(Boolean);
}

async function discoverPublicWebSearchHits(rootSource, rootUrl) {
    const queries = buildPublicWebSearchQueries(rootSource, rootUrl);
    const providerCounts = {};
    const providerErrors = {};
    const tasks = [];
    for (const query of queries) {
        tasks.push({ provider: "duckduckgo", query, run: () => searchWithDuckDuckGo(query) });
        tasks.push({ provider: "bing", query, run: () => searchWithBingHtml(query) });
        tasks.push({ provider: "google", query, run: () => searchWithGoogleHtml(query) });
        if (process.env.BRAVE_SEARCH_API_KEY) tasks.push({ provider: "brave_api", query, run: () => searchWithBraveApi(query) });
        if (process.env.GOOGLE_CSE_API_KEY && process.env.GOOGLE_CSE_CX) tasks.push({ provider: "google_cse_api", query, run: () => searchWithGoogleCse(query) });
    }
    const settled = await Promise.allSettled(tasks.map(task => task.run()));
    const hits = [];
    settled.forEach((result, index) => {
        const task = tasks[index];
        if (result.status === "fulfilled") {
            providerCounts[task.provider] = (providerCounts[task.provider] || 0) + result.value.length;
            hits.push(...result.value);
        } else {
            providerErrors[task.provider] = (providerErrors[task.provider] || 0) + 1;
        }
    });

    const unique = new Map();
    for (const rawHit of hits) {
        const hit = normalizeSearchHit(rawHit, rawHit.provider, rawHit.query);
        if (!hit || !isRelevantSearchHit(hit, rootSource, rootUrl)) continue;
        const key = normalizeUrl(hit.url);
        if (!key) continue;
        const existing = unique.get(key);
        if (existing) {
            existing.providers = [...new Set([...(existing.providers || [existing.provider]), hit.provider])];
            existing.queries = [...new Set([...(existing.queries || [existing.query]), hit.query])];
            if (!existing.snippet && hit.snippet) existing.snippet = hit.snippet;
            continue;
        }
        unique.set(key, { ...hit, providers: [hit.provider], queries: [hit.query] });
    }

    const ranked = [...unique.values()].map(hit => {
        const haystack = `${hit.title} ${hit.snippet} ${hit.url}`.toLowerCase();
        const { terms } = getSearchRelevanceTerms(rootSource, rootUrl);
        const relevance = terms.filter(term => haystack.includes(term)).length;
        return { ...hit, relevanceScore: relevance * 10 + (hit.providers?.length || 1) * 4 + Math.min(5, Math.floor((hit.snippet || "").length / 150)) };
    }).sort((a, b) => b.relevanceScore - a.relevanceScore);

    // Avoid letting a single directory or news domain dominate the collection.
    const selected = [];
    const hostCounts = new Map();
    for (const hit of ranked) {
        let host = "";
        try { host = new URL(hit.url).hostname.replace(/^www\./i, "").toLowerCase(); } catch {}
        const current = hostCounts.get(host) || 0;
        if (current >= 2) continue;
        selected.push(hit);
        hostCounts.set(host, current + 1);
        if (selected.length >= MAX_WEB_SEARCH_CANDIDATES) break;
    }
    return { queries, hits: selected, providerCounts, providerErrors };
}

function isPublicHttpUrl(value = "") {
    let url;
    try { url = new URL(value); } catch { return false; }
    if (!/^https?:$/.test(url.protocol)) return false;
    const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false;
    if (host.includes(":")) {
        // Block loopback, unique-local, link-local and IPv4-mapped IPv6 ranges.
        if (host === "::1" || host === "::" || /^f[cd]/i.test(host) || /^fe[89ab]/i.test(host) || host.startsWith("::ffff:")) return false;
    } else if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
        const parts = host.split(".").map(Number);
        if (parts.some(part => part < 0 || part > 255)) return false;
        const [a, b] = parts;
        if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
        if (a === 169 && b === 254) return false;
        if (a === 172 && b >= 16 && b <= 31) return false;
        if (a === 192 && b === 168) return false;
        if (a === 100 && b >= 64 && b <= 127) return false;
        if (a === 198 && (b === 18 || b === 19)) return false;
    }
    return true;
}

async function fetchPublicUrlWithRedirects(initialUrl, options = {}, timeoutMs = EXTERNAL_PAGE_TIMEOUT_MS, maxRedirects = 4) {
    let currentUrl = normalizeUrl(initialUrl);
    for (let hop = 0; hop <= maxRedirects; hop++) {
        if (!currentUrl || !isPublicHttpUrl(currentUrl)) throw new Error("BLOCKED_NON_PUBLIC_URL");
        const response = await fetchWithTimeout(currentUrl, { ...options, redirect: "manual" }, timeoutMs);
        if (![301, 302, 303, 307, 308].includes(Number(response.status))) return response;
        const location = response.headers?.get?.("location");
        if (!location) return response;
        currentUrl = normalizeUrl(location, currentUrl);
        if (!currentUrl || !isPublicHttpUrl(currentUrl)) throw new Error("BLOCKED_REDIRECT_TARGET");
    }
    throw new Error("TOO_MANY_REDIRECTS");
}

async function mapWithConcurrency(items, limit, worker) {
    const results = new Array(items.length);
    let nextIndex = 0;
    const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
        while (true) {
            const index = nextIndex++;
            if (index >= items.length) return;
            try { results[index] = await worker(items[index], index); }
            catch (error) { results[index] = { error: error?.message || String(error) }; }
        }
    });
    await Promise.all(workers);
    return results;
}

async function fetchExternalSearchEvidence(hits, rootUrl) {
    const selectedHits = (Array.isArray(hits) ? hits : []).slice(0, MAX_EXTERNAL_EVIDENCE_FETCHES);
    const results = await mapWithConcurrency(selectedHits, EXTERNAL_FETCH_CONCURRENCY, async hit => {
        const url = normalizeUrl(hit?.url || "");
        if (!url) return null;
        try {
            if (!isPublicHttpUrl(url)) return null;
            const response = await fetchPublicUrlWithRedirects(url, {
                method: "GET",
                headers: {
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
                    "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
                    "Accept-Language": "en-US,en;q=0.8"
                }
            }, EXTERNAL_PAGE_TIMEOUT_MS);
            const finalUrl = normalizeUrl(response.url || url);
            if (!response.ok) return null;
            if (!finalUrl || isSameHost(finalUrl, rootUrl)) return null;
            if (getReviewPlatformForUrl(finalUrl)) return null;
            let finalHost = "";
            try { finalHost = new URL(finalUrl).hostname.toLowerCase(); } catch {}
            if (SEARCH_SOCIAL_HOSTS.test(finalHost) || SEARCH_ENGINE_HOSTS.test(finalHost)) return null;
            const contentType = String(response.headers?.get?.("content-type") || "").toLowerCase();
            if (contentType && !/(text\/html|application\/xhtml\+xml|text\/plain)/i.test(contentType)) return null;
            const html = await response.text();
            const source = buildSource({ url, response, html });
            source.fetchFailure = detectPageCollectionFailure({ requestedUrl: url, response, source });
            if (source.fetchFailure || String(source.visibleText || "").trim().length < 280) return null;
            source.detectedSourcePlatform = source.sourcePlatform || source.platform || "website";
            // All non-social search discoveries are treated as public web pages
            // by the website evidence filter, even when a known publisher host
            // has its own platform label (for example, a company database).
            source.platform = "website";
            source.sourcePlatform = "website";
            source.discoveryOrigin = "public_web_search";
            source.sourceRole = "external_public_web";
            source.firstParty = false;
            source.domainRelationship = "external_domain_not_yet_independence_verified";
            source.independenceStatus = "not_yet_verified";
            source.sourceDomain = finalHost.replace(/^www\./i, "");
            source.sourceIndependence = "external_domain_not_yet_verified";
            source.searchResultTitle = hit.title || null;
            source.searchResultSnippet = hit.snippet || null;
            source.searchResultPublishedAt = hit.publishedAt || null;
            source.searchProviders = hit.providers || [hit.provider || "unknown"];
            source.searchQueries = hit.queries || [hit.query || ""];
            source.searchRelevanceScore = Number(hit.relevanceScore || 0);
            source.metadata = {
                ...(source.metadata && typeof source.metadata === "object" ? source.metadata : {}),
                pcfDiscovery: {
                    origin: source.discoveryOrigin,
                    sourceRole: source.sourceRole,
                    firstParty: source.firstParty,
                    domainRelationship: source.domainRelationship,
                    independenceStatus: source.independenceStatus,
                    detectedSourcePlatform: source.detectedSourcePlatform,
                    searchProviders: source.searchProviders,
                    searchQueries: source.searchQueries,
                    searchResultTitle: source.searchResultTitle,
                    searchResultPublishedAt: source.searchResultPublishedAt,
                    relevanceScore: source.searchRelevanceScore
                }
            };
            return source;
        } catch (error) {
            return null;
        }
    });
    return results.filter(Boolean);
}

// ------------------------------------------------------------
// INDEPENDENT CUSTOMER REVIEW DISCOVERY
// Company/product URL -> discover first-party product identities -> find exact
// product review URLs on platform-native pages (with a bounded three-engine
// Capterra URL fallback) -> fetch original review pages -> validate identity.
// ------------------------------------------------------------
function normalizeReviewName(value = "") {
    return htmlToPlainText(String(value || ""))
        .replace(/\s*[|–—:]\s*.*$/, "")
        .replace(/\s+-\s+.*$/, "")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^(?:the\s+)?(?:official\s+)?/i, "")
        .replace(/\s+(?:official\s+)?(?:website|site|homepage)$/i, "")
        .trim();
}

function isGenericProductName(value = "") {
    return /^(products?|services?|solutions?|platforms?|features?|resources?|pricing|overview|home|homepage|about(?: us)?|company|integrations?|customers?|industries|use cases?|technology|software|cloud|support|documentation|developers?|careers?|jobs?|blog|news|press|events?|contact(?: us)?|partners?|investors?|security|trust|legal|community|login|log in|sign in|get started|request demo|demo|free trial|case studies|customer stories|learning|learn|docs?|status|forum|marketplace|templates?|training(?: and certification| & certification)?|certification|enterprise|agile|project management|team playbook|all teams|all products|all solutions)$/i.test(String(value || "").trim());
}

function normalizeProductIdentityText(value = "", vendorName = "") {
    let text = htmlToPlainText(String(value || ""))
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[-_]+/g, " ")
        .replace(/\([^)]*\)/g, " ");
    const vendor = htmlToPlainText(String(vendorName || ""))
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .trim();
    if (vendor) {
        const escaped = vendor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        text = text.replace(new RegExp(`\\b${escaped}\\b`, "gi"), " ");
    }
    return text
        .replace(/\b(?:reviews?|ratings?|customer|user|software|product|platform|g2|capterra|trustradius)\b.*$/i, " ")
        .replace(/\b(?:19|20)\d{2}\b/g, " ")
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
}

function isIndustryCategoryName(value = "") {
    const normalized = normalizeProductIdentityText(value, "");
    if (!normalized) return true;
    const categoryPatterns = [
        /\b(?:financial services|public sector|telecommunications?|automotive|education|healthcare|health care|retail|manufacturing|government|banking|insurance|energy|automotion|automotor|sector publico|servicios financieros|telecomunicaciones|sector automotor|educacion|administracion publica)\b/i
    ];
    return categoryPatterns.some(pattern => pattern.test(normalized));
}

function isIndustryOrUseCaseUrl(value = "") {
    const segments = getPathSegmentsWithoutLocale(value).map(segment => segment.toLowerCase());
    if (!segments.length) return false;

    // Route nouns are not industry labels. Passing "products", "software",
    // "platform" or "app" into isIndustryCategoryName() normalized them to an
    // empty string (because that helper strips generic product vocabulary),
    // which made the empty value look like an industry category and rejected
    // every otherwise-valid product route. Exclude known route segments before
    // testing the remaining path labels for actual industry/use-case categories.
    const routeSegments = /^(?:products?|software|apps?|platforms?|solutions?|features?|services?|resources?)$/;

    if (segments.some(segment => /^(?:industr(?:y|ies)|use[-_]?cases?|sectors?|by[-_]?industry|customer[-_]?stories)$/.test(segment))) return true;

    const solutionIndex = segments.findIndex(segment => /^(?:solution|solutions)$/.test(segment));
    if (solutionIndex >= 0) {
        const solutionLabel = segments[solutionIndex + 1] || "";
        if (solutionLabel && !routeSegments.test(solutionLabel) && isIndustryCategoryName(solutionLabel)) return true;
    }

    return segments
        .filter(segment => !routeSegments.test(segment))
        .some(segment => isIndustryCategoryName(segment));
}

function isBrandSpecificSolution(url = "", label = "", company = "") {
    const segments = getPathSegmentsWithoutLocale(url);
    const solutionIndex = segments.findIndex(segment => /^(?:solution|solutions)$/i.test(segment));
    if (solutionIndex < 0 || !segments[solutionIndex + 1]) return false;
    const vendorText = normalizeProductIdentityText(company, "");
    const labelText = normalizeProductIdentityText(label, "");
    const slugText = normalizeProductIdentityText(segments[solutionIndex + 1], "");
    if (!vendorText) return false;
    return (labelText.includes(vendorText) && labelText !== vendorText) ||
        (slugText.includes(vendorText) && slugText !== vendorText);
}

function getPathSegmentsWithoutLocale(value = "") {
    let segments = [];
    try { segments = new URL(value).pathname.split("/").filter(Boolean); } catch { return []; }
    if (segments.length && /^[a-z]{2}(?:-[a-z]{2})?$/i.test(segments[0])) segments = segments.slice(1);
    return segments;
}

function discoverWebsiteProductCandidates(sources = [], rootSource = {}, rootUrl = "") {
    const company = derivePublicSubject(rootSource, rootUrl).subject || "";
    const candidates = [];
    const add = (raw, source, extraScore = 0, signal = "page_text") => {
        let name = normalizeReviewName(raw);
        if (!name || (company && name.toLowerCase() === company.toLowerCase())) return;
        name = name.replace(/^(?:introducing|meet|discover|explore|try|use)\s+/i, "").trim();
        // Preserve the official brand+product name (e.g. "GitLab Duo").
        // Stripping the vendor prefix weakened identity matching and made
        // distinct products look like generic one-word labels.
        name = name.replace(/\s+(?:official\s+)?(?:software|tool|solution|product)$/i, "").trim();
        name = name.replace(/\s+(?:overview|features?|pricing|reviews?)$/i, "").trim();
        if (name.length < 2 || name.length > 70 || isGenericProductName(name) || isIndustryCategoryName(name)) return;
        if (/^(?:all|our|the)\s+(?:products?|solutions?|services?|platforms?)$/i.test(name)) return;
        const url = String(source?.sourceUrl || source?.canonicalUrl || "");
        if (isIndustryOrUseCaseUrl(url)) return;
        const productPath = /\/(?:products?|software|apps?)\/[^/?#]+/i.test(url);
        const category = classifyWebsitePage(source || {}).pageCategory;
        const pathSignal = productPath ? 65 : 0;
        const categorySignal = category === "products_and_services" ? 18 : 0;
        const headingSignal = (source?.headings || []).some(h => String(h).trim().toLowerCase() === String(raw).trim().toLowerCase()) ? 8 : 0;
        const score = pathSignal + categorySignal + headingSignal + extraScore + Math.min(8, String(source?.visibleText || "").length / 1000);
        candidates.push({ name, score, sourceUrl: url || null, signal });
    };

    const firstParty = (Array.isArray(sources) ? sources : [])
        .filter(source => source && !source.fetchFailure)
        .filter(source => {
            const url = source.sourceUrl || source.canonicalUrl || "";
            return url && isSameHost(url, rootUrl);
        });

    // Only explicit product/software/app routes are strong product signals.
    // /solutions/<industry>, /industries and /use-cases are business segments,
    // not product identities, and must never seed review searches.
    for (const source of firstParty) {
        for (const link of (Array.isArray(source.linkTexts) ? source.linkTexts : [])) {
            const linkUrl = String(link?.url || "");
            if (!linkUrl || !isSameHost(linkUrl, rootUrl) || isIndustryOrUseCaseUrl(linkUrl)) continue;
            const explicitProductPath = /\/(?:products?|software|apps?)\/[^/?#]+/i.test(linkUrl);
            const brandedSolutionPath = isBrandSpecificSolution(linkUrl, link.text, company);
            const pathSegments = getPathSegmentsWithoutLocale(linkUrl);
            if (explicitProductPath || brandedSolutionPath) {
                add(link.text, { ...source, sourceUrl: linkUrl }, 85, "first_party_product_navigation_link");
                const segments = (() => { try { return new URL(linkUrl).pathname.split("/").filter(Boolean); } catch { return []; } })();
                const index = segments.findIndex(part => /^(?:products?|software|apps?)$/i.test(part));
                const slug = index >= 0 ? segments[index + 1] : "";
                if (slug) add(slug.replace(/[-_]+/g, " ").replace(/\b\w/g, c => c.toUpperCase()), { ...source, sourceUrl: linkUrl }, 70, "first_party_product_url_slug");
            }

            // Some SaaS sites expose product pages through named navigation routes
            // such as /platform/<name>, /app/<name>, or /<brand>-<product>, rather
            // than a literal /products/ route. Accept only concise, non-generic
            // anchor labels that carry an explicit product cue or map to a
            // product-like first-party path; generic navigation is rejected by add().
            const cleanLinkLabel = normalizeReviewName(link.text || "");
            const pathLooksProductSpecific = /\/(?:platform|app|apps|product|products|software|solutions?)\/[^/?#]+/i.test(linkUrl);
            const labelHasProductCue = /\b(?:product|platform|app|software|workspace|suite)\b/i.test(String(link.text || ""));
            if (!explicitProductPath && !brandedSolutionPath && cleanLinkLabel && cleanLinkLabel.length <= 55 &&
                (pathLooksProductSpecific || labelHasProductCue) && !isIndustryOrUseCaseUrl(linkUrl)) {
                add(cleanLinkLabel, { ...source, sourceUrl: linkUrl }, 52, "first_party_named_product_navigation_link");
            }
        }
    }

    for (const source of firstParty) {
        const url = source.sourceUrl || source.canonicalUrl || "";
        if (isIndustryOrUseCaseUrl(url)) continue;
        const productPath = /\/(?:products?|software|apps?)\/[^/?#]+/i.test(url) || isBrandSpecificSolution(url, source.title || source.ogTitle || "", company);
        const category = classifyWebsitePage(source).pageCategory;
        let isRootPage = false;
        try {
            const current = new URL(url);
            const root = new URL(rootUrl);
            isRootPage = current.pathname === "/" || current.pathname === "" || current.pathname === root.pathname;
        } catch {}
        const solutionRoute = getPathSegmentsWithoutLocale(url).some(segment => /^(?:solution|solutions)$/i.test(segment));
        const productPage = productPath || (isBrandSpecificSolution(url, source.title || source.ogTitle || "", company) && !isRootPage && !solutionRoute);
        if (productPage) {
            const titleParts = String(source.title || source.ogTitle || "").split(/\s*[|–—:]\s*|\s+-\s+/).filter(Boolean);
            if (titleParts[0]) add(titleParts[0], source, 24, "product_page_title");
            for (const heading of (Array.isArray(source.headings) ? source.headings : []).slice(0, 8)) {
                const headingWords = String(heading).trim().split(/\s+/).filter(Boolean);
                if (String(heading).length <= 45 && headingWords.length <= 3 && !/[.!?]/.test(String(heading)) && !isIndustryCategoryName(heading)) {
                    add(heading, source, 20, "product_page_heading");
                }
            }
        }
        if (productPath) {
            const segments = new URL(url).pathname.split("/").filter(Boolean);
            const index = segments.findIndex(part => /^(?:products?|software|apps?)$/i.test(part));
            const solutionIndex = segments.findIndex(part => /^(?:solutions?)$/i.test(part));
            const slug = index >= 0 ? segments[index + 1] : solutionIndex >= 0 ? segments[solutionIndex + 1] : "";
            if (slug && !isGenericProductName(slug.replace(/[-_]+/g, " ")) && !isIndustryCategoryName(slug)) {
                add(slug.replace(/[-_]+/g, " ").replace(/\b\w/g, c => c.toUpperCase()), source, 70, "first_party_product_url_slug");
            }
        }
    }

    // Capture explicit product declarations from first-party page copy.
    // These are weaker than product URLs/navigation and therefore receive a
    // lower score; arbitrary nouns from marketing copy are never promoted.
    const declarationPatterns = [
        /\b(?:our|the)\s+(?:flagship\s+)?product\s+(?:is|called|named)\s+([A-Z][A-Za-z0-9&.+ -]{1,48})/g,
        /\b(?:introducing|meet|discover)\s+([A-Z][A-Za-z0-9&.+ -]{1,48}?)(?=[.!?;,]|\s+(?:for|that|which|with|to)\b)/g,
        /\b([A-Z][A-Za-z0-9&.+ -]{1,42})\s+is\s+(?:our|the)\s+(?:product|platform|software|app)\b/g
    ];
    for (const source of firstParty) {
        const pageText = [source.title, source.ogTitle, source.description,
            ...(Array.isArray(source.headings) ? source.headings.slice(0, 12) : []),
            String(source.visibleText || "").slice(0, 12000)]
            .filter(Boolean).join("\n");
        for (const pattern of declarationPatterns) {
            pattern.lastIndex = 0;
            let match;
            let count = 0;
            while ((match = pattern.exec(pageText)) && count < 8) {
                const declaredName = String(match[1] || "").replace(/\s+/g, " ").trim();
                add(declaredName, source, 28, "first_party_explicit_product_declaration");
                count++;
            }
        }
    }

    const merged = new Map();
    for (const candidate of candidates) {
        const key = candidate.name.toLowerCase();
        const current = merged.get(key);
        if (!current || candidate.score > current.score) merged.set(key, candidate);
    }
    return [...merged.values()].sort((a, b) => b.score - a.score).slice(0, 8);
}
function discoverWebsiteProductNames(sources = [], rootSource = {}, rootUrl = "") {
    return discoverWebsiteProductCandidates(sources, rootSource, rootUrl).slice(0, 5).map(item => item.name);
}

function getReviewPlatformForUrl(value = "") {
    let hostname = "";
    try { hostname = new URL(value).hostname.replace(/^www\./i, "").toLowerCase(); } catch { return null; }
    return INDEPENDENT_REVIEW_PLATFORMS.find(platform => hostname === platform.host || hostname.endsWith(`.${platform.host}`)) || null;
}

function normalizeReviewHost(value = "") {
    try { return new URL(value).hostname.replace(/^www\./i, "").toLowerCase(); } catch { return ""; }
}

function reviewWebsiteDomainMatches(candidateUrl, targetUrl) {
    const expected = normalizeReviewHost(targetUrl);
    const observed = normalizeReviewHost(candidateUrl);
    if (!expected || !observed) return false;
    return observed === expected || observed.endsWith(`.${expected}`);
}

function hasExactTargetWebsiteLink(html = "", targetUrl = "") {
    if (!targetUrl) return false;
    const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = anchorRegex.exec(String(html)))) {
        const attributes = `<a ${match[1] || ""}>`;
        const href = getHtmlAttribute(attributes, "href");
        const resolved = normalizeUrl(href, targetUrl);
        if (!resolved || !reviewWebsiteDomainMatches(resolved, targetUrl)) continue;
        const inner = String(match[2] || "");
        const label = htmlToPlainText(inner) ||
            getHtmlAttribute(attributes, "aria-label") ||
            getHtmlAttribute(attributes, "title") ||
            getHtmlAttribute(inner.match(/<img\b[^>]*>/i)?.[0] || "", "alt");
        if (label.trim()) return true;
    }
    return false;
}

function buildIndependentReviewQueries(platform, target = {}) {
    if (platform.id === "trustpilot" || platform.discoveryMode === "company_domain") return [];
    const products = Array.isArray(target.productNames) ? target.productNames.slice(0, 1) : [];
    const names = target.scope === "company_website"
        ? [...products, target.vendorName]
        : (products.length ? products : [target.submittedProductName, target.vendorName]);
    return [...new Set(names.map(value => String(value || "").trim()).filter(Boolean))].slice(0, 2);
}

function extractNativeReviewDiscoveryLinks(html = "", baseUrl = "", platform) {
    const found = new Map();
    const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = anchorRegex.exec(String(html)))) {
        const openingTag = `<a ${match[1] || ""}>`;
        const href = getHtmlAttribute(openingTag, "href");
        const url = normalizeUrl(href, baseUrl);
        if (!url || getReviewPlatformForUrl(url)?.id !== platform.id) continue;
        let pathname = "";
        try { pathname = new URL(url).pathname; } catch {}
        if (!platform.urlPattern.test(pathname)) continue;
        if (!found.has(url)) {
            found.set(url, {
                url,
                title: htmlToPlainText(match[2] || "").slice(0, 400),
                snippet: "",
                discoveryOrigin: "platform_native_search"
            });
        }
    }
    // Some platform result pages expose product URLs in JSON/script state
    // without a normal anchor. Only accept URLs on the platform's own host.
    const urlRegex = /(?:https?:\\?\/\\?\/|\\?\/)[^\s"'<>\\]{4,500}/gi;
    while ((match = urlRegex.exec(String(html)))) {
        const raw = String(match[0] || "").replace(/\\\//g, "/").replace(/\\u0026/gi, "&");
        const url = normalizeUrl(raw, baseUrl);
        if (!url || getReviewPlatformForUrl(url)?.id !== platform.id) continue;
        let pathname = "";
        try { pathname = new URL(url).pathname; } catch {}
        if (!platform.urlPattern.test(pathname) || found.has(url)) continue;
        found.set(url, { url, title: "", snippet: "", discoveryOrigin: "platform_native_embedded_url" });
    }
    return [...found.values()];
}

async function searchIndependentReviewPlatform(platform, target = {}) {
    const queries = buildIndependentReviewQueries(platform, target);
    const providerErrors = {};
    const providerAttempts = [];
    const hitsByUrl = new Map();
    const discoveryPages = [];

    if (platform.discoveryMode === "company_domain") {
        if (target.scope === "company_website" && target.rootUrl) {
            const targetHost = normalizeReviewHost(target.rootUrl);
            if (targetHost) {
                const directUrl = `https://www.trustpilot.com/review/${targetHost}`;
                hitsByUrl.set(directUrl, { url: directUrl, title: `${target.vendorName || targetHost} Reviews`, snippet: "Domain-keyed company profile", providers: ["trustpilot_native_domain_profile"] });
            }
        }
        return {
            queries: [], hits: [...hitsByUrl.values()], providerErrors, providerAttempts,
            discoveryPages: target.scope === "company_website" && hitsByUrl.size ? [{ url: [...hitsByUrl.keys()][0], status: "domain_keyed_direct_lookup" }] : [],
            discoveryPageCount: target.scope === "company_website" && hitsByUrl.size ? 1 : 0,
            discoveryStatus: hitsByUrl.size ? "domain_keyed_native_profile_candidate" : "not_applicable_to_product_scope"
        };
    }

    if (platform.discoveryMode === "vendor_directory" || platform.discoveryMode === "product_directory") {
        const directoryUrl = platform.directoryUrl;
        providerAttempts.push({ platform: platform.id, url: directoryUrl, discoveryMethod: platform.discoveryMode });
        try {
            const response = await fetchPublicUrlWithRedirects(directoryUrl, {
                method: "GET",
                headers: {
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
                    "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.7",
                    "Accept-Language": "en-US,en;q=0.8"
                }
            }, REVIEW_DISCOVERY_TIMEOUT_MS, 3);
            if (!response.ok) throw new Error(`HTTP_${response.status}`);
            const finalUrl = normalizeUrl(response.url || directoryUrl);
            if (!finalUrl || getReviewPlatformForUrl(finalUrl)?.id !== platform.id) throw new Error("PLATFORM_REDIRECT_MISMATCH");
            const body = await response.text();
            const directorySource = buildSource({ url: finalUrl, response, html: body });
            const failure = detectPageCollectionFailure({ requestedUrl: directoryUrl, response, source: directorySource });
            if (failure) throw new Error(failure.reasonCode);
            discoveryPages.push({ url: finalUrl, status: "accessible", htmlLength: body.length, candidateCount: 0 });

            const directoryLinks = extractNativeReviewDiscoveryLinks(body, finalUrl, platform);
            if (platform.discoveryMode === "product_directory") {
                const expectedProducts = (target.productNames || []).map(name => normalizeProductIdentityText(name, target.vendorName)).filter(Boolean);
                const matched = directoryLinks.filter(link => {
                    const name = normalizeProductIdentityText(link.title || "", target.vendorName);
                    return name && expectedProducts.includes(name);
                });
                for (const link of matched) hitsByUrl.set(link.url, { ...link, providers: [platform.id], queries: expectedProducts });
                discoveryPages[0].candidateCount = matched.length;
            } else {
                const expectedVendor = normalizeProductIdentityText(target.vendorName || "", "");
                const vendorLink = directoryLinks.find(link => normalizeProductIdentityText(link.title || "", "") === expectedVendor);
                if (vendorLink) {
                    providerAttempts.push({ platform: platform.id, url: vendorLink.url, discoveryMethod: "exact_vendor_detail_page" });
                    const vendorResponse = await fetchPublicUrlWithRedirects(vendorLink.url, {
                        method: "GET",
                        headers: {
                            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
                            "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.7",
                            "Accept-Language": "en-US,en;q=0.8"
                        }
                    }, REVIEW_DISCOVERY_TIMEOUT_MS, 3);
                    if (!vendorResponse.ok) throw new Error(`VENDOR_PAGE_HTTP_${vendorResponse.status}`);
                    const vendorFinalUrl = normalizeUrl(vendorResponse.url || vendorLink.url);
                    if (!vendorFinalUrl || getReviewPlatformForUrl(vendorFinalUrl)?.id !== platform.id) throw new Error("VENDOR_PAGE_PLATFORM_REDIRECT_MISMATCH");
                    const vendorHtml = await vendorResponse.text();
                    const vendorSource = buildSource({ url: vendorFinalUrl, response: vendorResponse, html: vendorHtml });
                    const vendorFailure = detectPageCollectionFailure({ requestedUrl: vendorLink.url, response: vendorResponse, source: vendorSource });
                    if (vendorFailure) throw new Error(vendorFailure.reasonCode);
                    const productLinks = extractNativeReviewDiscoveryLinks(vendorHtml, vendorFinalUrl, platform);
                    const expectedProducts = (target.productNames || []).map(name => normalizeProductIdentityText(name, target.vendorName)).filter(Boolean);
                    const matchedProducts = productLinks.filter(link => {
                        if (target.scope === "product_page") return expectedProducts.includes(normalizeProductIdentityText(link.title || "", target.vendorName));
                        return expectedProducts.includes(normalizeProductIdentityText(link.title || "", target.vendorName));
                    });
                    for (const link of matchedProducts) hitsByUrl.set(link.url, { ...link, providers: [platform.id], queries: [target.vendorName] });
                    discoveryPages.push({ url: vendorFinalUrl, status: "accessible", htmlLength: vendorHtml.length, candidateCount: matchedProducts.length });
                } else {
                    discoveryPages[0].vendorMatchStatus = "exact_vendor_not_found_in_directory";
                }
            }
        } catch (error) {
            providerErrors[platform.id] = [{ url: directoryUrl, error: error?.message || String(error) }];
            discoveryPages.push({ url: directoryUrl, status: "failed", htmlLength: 0, candidateCount: 0, error: error?.message || String(error) });
        }
        const hits = [...hitsByUrl.values()].slice(0, MAX_REVIEW_SEARCH_HITS_PER_PLATFORM);
        const successfulPages = discoveryPages.filter(page => page.status === "accessible").length;
        return {
            queries: platform.discoveryMode === "vendor_directory" ? [target.vendorName] : (target.productNames || []),
            hits, providerErrors, providerAttempts, discoveryPages,
            discoveryPageCount: successfulPages,
            discoveryStatus: successfulPages
                ? hits.length ? "platform_native_directory_accessible_with_exact_candidates" : "platform_native_directory_accessible_no_exact_candidates"
                : "native_discovery_unavailable"
        };
    }

    const discoveryJobs = queries.map(query => ({ query, url: platform.searchUrl(query) }));
    providerAttempts.push(...discoveryJobs.map(job => ({ platform: platform.id, query: job.query, url: job.url, discoveryMethod: "platform_native_search" })));
    const pages = await mapWithConcurrency(discoveryJobs, 2, async job => {
        try {
            const response = await fetchPublicUrlWithRedirects(job.url, {
                method: "GET",
                headers: {
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
                    "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.7",
                    "Accept-Language": "en-US,en;q=0.8"
                }
            }, REVIEW_DISCOVERY_TIMEOUT_MS, 3);
            if (!response.ok) throw new Error(`HTTP_${response.status}`);
            const finalUrl = normalizeUrl(response.url || job.url);
            if (!finalUrl || getReviewPlatformForUrl(finalUrl)?.id !== platform.id) throw new Error("PLATFORM_REDIRECT_MISMATCH");
            const contentType = String(response.headers?.get?.("content-type") || "").toLowerCase();
            if (contentType && !/(text\/html|application\/xhtml\+xml|application\/json|text\/plain)/i.test(contentType)) throw new Error("NON_HTML_DISCOVERY_RESPONSE");
            const body = await response.text();
            const discoverySource = buildSource({ url: finalUrl, response, html: body });
            const discoveryFailure = detectPageCollectionFailure({ requestedUrl: job.url, response, source: discoverySource });
            if (discoveryFailure) throw new Error(discoveryFailure.reasonCode);
            const links = extractNativeReviewDiscoveryLinks(body, finalUrl, platform);
            const directPath = (() => { try { return platform.urlPattern.test(new URL(finalUrl).pathname); } catch { return false; } })();
            if (directPath) links.unshift({ url: finalUrl, title: extractTitle(body) || "", snippet: "", discoveryOrigin: "platform_native_direct_page" });
            return { query: job.query, url: finalUrl, status: "accessible", htmlLength: body.length, links, html: body };
        } catch (error) {
            return { query: job.query, url: job.url, status: "failed", error: error?.message || String(error), links: [] };
        }
    });

    for (const page of pages) {
        discoveryPages.push({ query: page.query, url: page.url, status: page.status, htmlLength: page.htmlLength || 0, candidateCount: page.links?.length || 0, error: page.error || null });
        if (page.error) {
            providerErrors[platform.id] = providerErrors[platform.id] || [];
            providerErrors[platform.id].push({ query: page.query, error: page.error });
        }
        for (const hit of page.links || []) {
            const key = normalizeUrl(hit.url || "");
            if (!key) continue;
            const existing = hitsByUrl.get(key);
            if (existing) {
                existing.queries = [...new Set([...(existing.queries || []), page.query])];
            } else {
                hitsByUrl.set(key, { ...hit, providers: [platform.id], queries: [page.query] });
            }
        }
    }

    const hits = [...hitsByUrl.values()].slice(0, MAX_REVIEW_SEARCH_HITS_PER_PLATFORM);
    const successfulPages = pages.filter(page => page.status === "accessible").length;
    return {
        queries, hits, providerErrors, providerAttempts, discoveryPages,
        discoveryPageCount: successfulPages,
        discoveryStatus: successfulPages
            ? hits.length ? "native_discovery_accessible_with_candidates" : "native_discovery_accessible_no_matching_pages"
            : "native_discovery_unavailable"
    };
}

function reviewObjectText(value) {
    if (typeof value === "string") return cleanText(value, 7000);
    if (Array.isArray(value)) return value.map(reviewObjectText).filter(Boolean).join("\n");
    if (!value || typeof value !== "object") return "";
    const direct = [value.text, value.value, value.answer, value.content, value.body, value.comment]
        .filter(item => typeof item === "string");
    if (direct.length) return cleanText(direct.join("\n"), 7000);
    return "";
}

function numericReviewRating(value) {
    if (value && typeof value === "object") value = value.ratingValue ?? value.value ?? value.score;
    const number = Number(String(value ?? "").match(/\d+(?:\.\d+)?/)?.[0]);
    return Number.isFinite(number) && number >= 0 && number <= 10 ? number : null;
}

function reviewAuthorName(value) {
    if (typeof value === "string") return cleanText(value, 160);
    if (value && typeof value === "object") return cleanText(value.name || value.displayName || value.fullName || "", 160);
    return "";
}

function stableReviewHash(value = "") {
    let hash = 2166136261;
    for (const char of String(value)) {
        hash ^= char.charCodeAt(0);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
}

function addStructuredReviewCandidate(object, pageUrl, output) {
    if (!object || typeof object !== "object" || Array.isArray(object)) return;
    const rawType = Array.isArray(object["@type"]) ? object["@type"].join(" ") : String(object["@type"] || "");
    const hasRatingSignal = object.reviewRating || object.ratingValue || object.rating || object.overallRating || object.star_rating || object.starRating || object.recommendationScore;
    const hasReviewerSignal = object.author || object.reviewer || object.user || object.reviewer_name;
    const hasDateSignal = object.datePublished || object.publishedAt || object.submitted_at || object.published_at || object.date || object.review_date;
    const hasExplicitReviewBody = object.reviewBody || object.reviewText || object.review_text || object.review_body;
    const reviewLike = /review/i.test(rawType) || hasExplicitReviewBody || (typeof object.text === "string" && (hasRatingSignal || hasReviewerSignal || hasDateSignal));
    if (!reviewLike) return;
    const body = cleanText(
        object.reviewBody || object.reviewText || object.review_text || object.review_body || object.comment || object.body || object.text || "",
        7000
    );
    if (body.length < 70) return;
    const rating = numericReviewRating(object.reviewRating || object.ratingValue || object.rating || object.overallRating || object.star_rating || object.starRating);
    const authorObject = object.author || object.reviewer || object.user || object.reviewer_name || {};
    const author = reviewAuthorName(authorObject);
    const authorCompany = typeof authorObject === "object"
        ? cleanText(authorObject.company || authorObject.companyName || authorObject.organization || authorObject.worksFor?.name || "", 180)
        : "";
    const authorJobTitle = typeof authorObject === "object"
        ? cleanText(authorObject.jobTitle || authorObject.job_title || authorObject.title || authorObject.role || "", 180)
        : "";
    const authorCompanySize = typeof authorObject === "object"
        ? cleanText(authorObject.companySize || authorObject.company_size || "", 120)
        : "";
    const authorIndustry = typeof authorObject === "object"
        ? cleanText(authorObject.industry || "", 160)
        : "";
    const authorDepartment = typeof authorObject === "object"
        ? cleanText(authorObject.department || "", 120)
        : "";
    const date = cleanText(object.datePublished || object.publishedAt || object.submitted_at || object.published_at || object.date || object.review_date || "", 80);
    const title = cleanText(object.headline || object.name || object.title || "", 300);
    const itemReviewed = object.itemReviewed || object.product || object.software || {};
    const productName = cleanText(
        object.productName || object.product_name || (typeof itemReviewed === "string" ? itemReviewed : itemReviewed?.name) || object.productTitle || "",
        180
    );
    const reviewUrl = normalizeUrl(object.reviewUrl || object.review_url || object.url || object.permalink || object.attribution?.url || "", pageUrl);
    const pros = cleanText(object.pros || object.likes || object.positiveNotes || object.whatDoYouLikeBest || "", 1800);
    const cons = cleanText(object.cons || object.dislikes || object.negativeNotes || object.whatDoYouDislike || "", 1800);
    if (rating === null && !author && !date && !/review/i.test(rawType)) return;
    output.push({
        reviewId: String(object.id || object.reviewId || object.review_id || object.survey_response_id || "").slice(0, 180) || null,
        reviewIdOrigin: (object.id || object.reviewId || object.review_id || object.survey_response_id) ? "platform_structured_record" : null,
        reviewLocator: (object.id || object.reviewId || object.review_id || object.survey_response_id)
            ? `structured_review_id:${String(object.id || object.reviewId || object.review_id || object.survey_response_id).slice(0, 180)}`
            : null,
        title: title || null,
        text: body,
        rating,
        ratingScale: object.ratingScale || object.rating_scale || null,
        date: date || null,
        reviewer: {
            name: author || null,
            company: authorCompany || null,
            jobTitle: authorJobTitle || null,
            companySize: authorCompanySize || null,
            industry: authorIndustry || null,
            department: authorDepartment || null
        },
        productName: productName || null,
        reviewUrl: reviewUrl || pageUrl,
        pros: pros || null,
        cons: cons || null,
        ratingOriginal: numericReviewRating(object.ratingOriginal || object.rating_original),
        recommendationScore: numericReviewRating(object.recommendationScore || object.recommendation_score),
        likelihoodToRecommend: cleanText(object.likelihoodToRecommend || object.likelihood_to_recommend || "", 2200) || null,
        yearsExperience: object.yearsExperience ?? object.years_experience ?? null,
        roi: Array.isArray(object.roi) ? object.roi.map(item => cleanText(String(item), 800)).filter(Boolean).slice(0, 10) : [],
        platformData: object.platformData && typeof object.platformData === "object" ? object.platformData : null,
        incentivized: object.incentivized ?? object.review_incentive ?? object.isIncentivized ?? null,
        verified: object.verified_current_user ?? object.validated_reviewer ?? object.verified ?? null,
        sourceLabel: object.reviewSource || object.review_source || object.source || null,
        extractionMethod: "structured_review_object"
    });
}

function collectReviewObjects(value, pageUrl, output, state = { nodes: 0 }, depth = 0) {
    if (!value || depth > 12 || state.nodes > 30000) return;
    state.nodes++;
    if (Array.isArray(value)) {
        for (const item of value) collectReviewObjects(item, pageUrl, output, state, depth + 1);
        return;
    }
    if (typeof value !== "object") return;
    addStructuredReviewCandidate(value, pageUrl, output);
    for (const [key, child] of Object.entries(value)) {
        if (child && typeof child === "object") collectReviewObjects(child, pageUrl, output, state, depth + 1);
        else if (key === "reviews" && typeof child === "string") {
            try { collectReviewObjects(JSON.parse(child), pageUrl, output, state, depth + 1); } catch {}
        }
    }
}

function extractReviewJsonPayloads(html = "", pageUrl = "") {
    const records = [];
    const regex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let match;
    let inspected = 0;
    while ((match = regex.exec(String(html))) && inspected < 30) {
        const attrs = String(match[1] || "");
        const content = String(match[2] || "").trim();
        if (!content || content.length > 1800000) continue;
        if (!/(application\/ld\+json|application\/json|__NEXT_DATA__|__APOLLO_STATE__|__NUXT__|initialState)/i.test(attrs + " " + content.slice(0, 200))) continue;
        inspected++;
        const start = content.indexOf("{");
        const end = content.lastIndexOf("}");
        const candidate = content.startsWith("[") && content.endsWith("]")
            ? content
            : (start >= 0 && end > start ? content.slice(start, end + 1) : content);
        try { collectReviewObjects(JSON.parse(candidate), pageUrl, records); } catch {}
    }
    return records;
}

function extractReviewBlockCandidates(html = "", pageUrl = "", pageTitle = "") {
    const output = [];
    const regex = /<(article|li|div)\b([^>]*(?:(?:class|id|data-testid|data-qa)=["'][^"']*(?:review|rating|testimonial)[^"']*["']|data-service-review-card-paper(?:\s|=|>))[^>]*)>([\s\S]*?)<\/\1>/gi;
    let match;
    let inspected = 0;
    while ((match = regex.exec(String(html))) && inspected < 80) {
        inspected++;
        const block = match[3] || "";
        const text = cleanText(block, 7000);
        if (text.length < 120) continue;
        const ratingMatch = text.match(/(?:rated?\s*)?(\d(?:\.\d)?)\s*(?:\/|out of)\s*(5|10)|(?:rating|score)[^\d]{0,16}(\d(?:\.\d)?)/i);
        const rating = ratingMatch ? numericReviewRating(ratingMatch[1] || ratingMatch[3]) : null;
        const title = stripTags(block.match(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i)?.[1] || block.match(/<strong[^>]*>([\s\S]*?)<\/strong>/i)?.[1] || "").slice(0, 300);
        const anchorTag = block.match(/<a\b[^>]*>/i)?.[0] || "";
        const anchor = anchorTag.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1] || "";
        const candidateReviewUrl = normalizeUrl(anchor, pageUrl);
        let candidateReviewPath = "";
        try { const parsedReviewUrl = new URL(candidateReviewUrl); candidateReviewPath = `${parsedReviewUrl.pathname}${parsedReviewUrl.search}`; } catch {}
        const reviewUrl = candidateReviewUrl && (/\/reviews?\/[^/?#]+/i.test(candidateReviewPath) || /[?&]review[_-]?id=/i.test(candidateReviewPath)) ? candidateReviewUrl : null;
        const openingTag = `<${match[1]} ${match[2] || ""}>`;
        const dataReviewId = getHtmlAttribute(openingTag, "data-review-id") || getHtmlAttribute(openingTag, "data-id");
        const domId = getHtmlAttribute(openingTag, "id");
        const testId = getHtmlAttribute(openingTag, "data-testid") || getHtmlAttribute(openingTag, "data-qa");
        const reviewLocator = dataReviewId ? `data-review-id=${dataReviewId}` : domId ? `#${domId}` : testId ? `data-testid=${testId}` : null;
        const date = text.match(/\b20\d{2}[-/]\d{1,2}[-/]\d{1,2}\b/)?.[0] || "";
        if (rating === null && !date && !/reviewer|verified user|customer review/i.test(text)) continue;
        output.push({
            reviewId: dataReviewId || null,
            reviewIdOrigin: dataReviewId ? "platform_dom_attribute" : null,
            reviewLocator,
            title: title || null,
            text,
            rating,
            ratingScale: null,
            date: date || null,
            reviewer: {},
            productName: null,
            reviewUrl: reviewUrl && getReviewPlatformForUrl(reviewUrl) ? reviewUrl : null,
            pros: null,
            cons: null,
            incentivized: null,
            verified: null,
            sourceLabel: null,
            extractionMethod: "review_html_block"
        });
    }
    return output;
}

function isIndividualReviewPage(platformId, pageUrl) {
    // Do not turn an entire product/vendor review-listing page into one
    // synthetic review. Whole-page fallback is allowed only when the URL
    // itself contains an explicit review identifier/permalink signal.
    const value = String(pageUrl || "");
    if (/[?&](?:review[_-]?id|reviewId)=/i.test(value)) return true;
    let pathname = "";
    try { pathname = new URL(value).pathname; } catch { return false; }
    if (platformId === "trustpilot" || platformId === "gartner_peer_insights") return false;
    if (platformId === "g2") return /^\/products\/[^/]+\/reviews\/[^/]+(?:\/|$)/i.test(pathname);
    if (platformId === "capterra") return /^\/reviews\/[^/]+\/[^/]+(?:\/|$)/i.test(pathname);
    if (platformId === "trustradius") return /^\/reviews\/[^/]+\/[^/]+(?:\/|$)/i.test(pathname);
    return /^\/review\/[^/]+\/[^/]+(?:\/|$)/i.test(pathname);
}

function getReviewProductSlug(platformId, pageUrl) {
    let pathname = "";
    try { pathname = new URL(pageUrl).pathname; } catch { return null; }
    let match = null;
    if (platformId === "g2" || platformId === "trustradius") {
        match = pathname.match(/\/(?:products?)\/([^/]+)(?:\/|$)/i);
    } else if (platformId === "capterra") {
        match = pathname.match(/\/p\/[^/]+\/([^/]+)(?:\/|$)/i);
        if (!match) match = pathname.match(/\/software\/([^/]+)(?:\/|$)/i);
        if (!match) match = pathname.match(/\/reviews?\/([^/]+)(?:\/|$)/i);
    } else if (platformId === "peerspot") {
        match = pathname.match(/\/products\/([^/]+?)(?:-reviews|\/reviews?|$)/i);
    } else if (["getapp", "software_advice"].includes(platformId)) {
        match = pathname.match(/\/software\/([^/]+)(?:\/|$)/i);
        if (!match) match = pathname.match(/\/a\/([^/]+)(?:\/|$)/i);
        if (!match) match = pathname.match(/\/([^/]+)\/a\/([^/]+)(?:\/|$)/i);
        if (match && match.length > 2 && match[2]) match = [match[0], match[2]];
    } else if (platformId === "gartner_peer_insights") {
        // Gartner market routes can identify a category rather than a product;
        // rely on the fetched page title and vendor-domain proof for identity.
        match = null;
    } else if (platformId === "product_hunt") {
        match = pathname.match(/\/products\/([^/]+)(?:\/|$)/i);
    } else if (platformId === "sourceforge") {
        match = pathname.match(/\/software\/product\/([^/]+)(?:\/|$)/i);
    }
    let slug = match?.[1] ? decodeURIComponent(match[1]).replace(/[-_]+/g, " ") : null;
    if (slug) slug = slug.replace(/\s+(?:reviews?|ratings?)$/i, "").trim();
    return slug || null;
}

function findExactReviewProduct(value, productNames = [], vendorName = "") {
    const observed = normalizeProductIdentityText(value, vendorName);
    if (!observed) return null;
    for (const expectedName of productNames) {
        const expected = normalizeProductIdentityText(expectedName, vendorName);
        if (expected && observed === expected) return expectedName;
    }
    return null;
}

function matchReviewProductIdentity(explicitProductName, pageTitle, pageUrl, productNames = [], vendorName = "", reviewUrl = "") {
    const urlSlug = getReviewProductSlug(
        getReviewPlatformForUrl(pageUrl)?.id || getReviewPlatformForUrl(reviewUrl)?.id || "",
        pageUrl
    );
    const urlProduct = urlSlug ? findExactReviewProduct(urlSlug, productNames, vendorName) : null;
    const titleProduct = findExactReviewProduct(pageTitle, productNames, vendorName);

    // If the source URL names a product, it is authoritative and must match.
    // A correct JSON product field cannot rescue a review hosted on a different
    // product's review page.
    if (urlSlug && !urlProduct) {
        return { matched: false, productName: null, basis: "source_url_product_mismatch", reason: "source_url_product_mismatch", detectedSourceProduct: urlSlug };
    }
    if (urlProduct && titleProduct && urlProduct !== titleProduct) {
        return { matched: false, productName: null, basis: "source_title_url_product_conflict", reason: "source_title_url_product_conflict", detectedSourceProduct: urlSlug, detectedTitleProduct: titleProduct };
    }
    const sourceProduct = urlProduct || titleProduct;
    if (!sourceProduct) {
        return { matched: false, productName: null, basis: "source_product_identity_unverified", reason: "source_product_identity_unverified" };
    }

    const recordProduct = explicitProductName
        ? findExactReviewProduct(explicitProductName, productNames, vendorName)
        : null;
    if (explicitProductName && !recordProduct) {
        return { matched: false, productName: null, basis: "review_data_product_mismatch", reason: "review_data_product_mismatch", detectedReviewProduct: String(explicitProductName).slice(0, 180), detectedSourceProduct: sourceProduct };
    }
    if (recordProduct && recordProduct !== sourceProduct) {
        return { matched: false, productName: null, basis: "review_data_source_product_conflict", reason: "review_data_source_product_conflict", detectedReviewProduct: recordProduct, detectedSourceProduct: sourceProduct };
    }

    // If an individual review permalink itself exposes a product slug, it must
    // agree with both the product-review page and the extracted review record.
    const reviewSlug = reviewUrl ? getReviewProductSlug(getReviewPlatformForUrl(reviewUrl)?.id || "", reviewUrl) : null;
    if (reviewSlug) {
        const reviewUrlProduct = findExactReviewProduct(reviewSlug, productNames, vendorName);
        if (!reviewUrlProduct || reviewUrlProduct !== sourceProduct) {
            return { matched: false, productName: null, basis: "individual_review_url_product_conflict", reason: "individual_review_url_product_conflict", detectedReviewUrlProduct: reviewSlug, detectedSourceProduct: sourceProduct };
        }
    }

    return {
        matched: true,
        productName: sourceProduct,
        basis: explicitProductName ? "source_url_and_review_data_exact_product_match" : "source_url_or_title_exact_product_context",
        sourceProductName: sourceProduct,
        reviewDataProductName: recordProduct || null
    };
}
function extractIndependentReviewRecords(html, pageUrl, platform, pageTitle, productNames = [], vendorName = "", audit = {}, target = {}) {
    audit.productMismatchCount = 0;
    audit.websiteIdentityVerified = hasExactTargetWebsiteLink(html, target.rootUrl || "");
    audit.candidateRecordCount = 0;
    audit.rejectedReviewRecords = [];
    const candidates = [
        ...extractReviewJsonPayloads(html, pageUrl),
        ...extractReviewBlockCandidates(html, pageUrl, pageTitle)
    ];
    if (!candidates.length && isIndividualReviewPage(platform.id, pageUrl)) {
        const visibleText = extractText(html);
        if (visibleText.length >= 220) {
            candidates.push({
                reviewId: null,
                reviewIdOrigin: null,
                reviewLocator: null,
                title: pageTitle || null,
                text: visibleText,
                rating: null,
                ratingScale: null,
                date: extractDate(html) || null,
                reviewer: { name: extractAuthor(html) || null },
                productName: null,
                reviewUrl: null,
                pros: null,
                cons: null,
                incentivized: null,
                verified: null,
                sourceLabel: null,
                extractionMethod: "individual_review_page"
            });
        }
    }

    const deduped = new Map();
    for (const item of candidates) {
        audit.candidateRecordCount++;
        const body = cleanText(item.text || "", 7000);
        if (body.length < 70) continue;
        let reviewUrl = normalizeUrl(item.reviewUrl || "", pageUrl) || "";
        if (reviewUrl && normalizeUrl(reviewUrl) !== normalizeUrl(pageUrl)) {
            const reviewPlatform = getReviewPlatformForUrl(reviewUrl);
            let reviewPath = "";
            let hasIndividualReviewId = false;
            try {
                const parsedReview = new URL(reviewUrl);
                reviewPath = parsedReview.pathname;
                hasIndividualReviewId = parsedReview.searchParams.has("review_id") || parsedReview.searchParams.has("reviewId");
                const segments = reviewPath.split("/").filter(Boolean);
                const reviewSegment = segments.findIndex(segment => /^(?:review|reviews)$/i.test(segment));
                hasIndividualReviewId = hasIndividualReviewId || (reviewSegment >= 0 && segments.length > reviewSegment + 1);
            } catch {}
            if (reviewPlatform?.id !== platform.id || !hasIndividualReviewId) reviewUrl = "";
        }
        const productMatch = matchReviewProductIdentity(
            item.productName || "",
            pageTitle,
            pageUrl,
            productNames,
            vendorName,
            reviewUrl
        );
        // The platform's original product/vendor page must explicitly link to
        // the exact website submitted by the user. For product-page inputs,
        // the product identity must also match the submitted product exactly.
        const domainMatched = !!audit.websiteIdentityVerified;
        const isTargetProduct = target.scope === "product_page";
        const identityAccepted = isTargetProduct
            ? domainMatched && productMatch.matched
            : domainMatched;
        if (!identityAccepted) {
            audit.productMismatchCount++;
            const rejectionReason = !domainMatched
                ? "submitted_website_domain_not_verified_on_platform_page"
                : (productMatch.reason || "submitted_product_identity_not_verified");
            if (audit.rejectedReviewRecords.length < 30) {
                audit.rejectedReviewRecords.push({
                    rejectionReason,
                    reviewId: item.reviewId || null,
                    reviewIdOrigin: item.reviewIdOrigin || null,
                    title: cleanText(item.title || pageTitle || "", 300) || null,
                    platform: platform.id,
                    sourcePageUrl: normalizeUrl(pageUrl) || pageUrl,
                    reviewUrl: reviewUrl || null,
                    expectedProductNames: productNames.slice(0, 8),
                    explicitReviewProductName: item.productName || null,
                    detectedSourceProduct: productMatch.detectedSourceProduct || null,
                    detectedTitleProduct: productMatch.detectedTitleProduct || null,
                    detectedReviewProduct: productMatch.detectedReviewProduct || null,
                    detectedReviewUrlProduct: productMatch.detectedReviewUrlProduct || null,
                    identityBasis: productMatch.basis || null,
                    extractionMethod: item.extractionMethod || "unknown",
                    reviewer: item.reviewer || null,
                    rating: item.rating ?? null,
                    date: item.date || null,
                    reviewTextDump: body.slice(0, 2500)
                });
            }
            continue;
        }
        const fingerprint = `${platform.id}|${item.reviewId || reviewUrl || ""}|${String(item.title || "").toLowerCase()}|${body.slice(0, 500).toLowerCase()}`;
        if (!deduped.has(fingerprint)) {
            deduped.set(fingerprint, {
                ...item,
                text: body,
                productName: isTargetProduct ? productMatch.productName : (item.productName || productMatch.productName || null),
                productIdentityStatus: isTargetProduct ? "matched_first_party_product_identity" : "matched_first_party_website_domain",
                productIdentityBasis: isTargetProduct ? productMatch.basis : "platform_page_links_to_exact_submitted_website_domain",
                companyWebsiteIdentityStatus: "matched_exact_submitted_website_domain",
                companyWebsiteDomain: normalizeReviewHost(target.rootUrl || "") || null,
                reviewUrl: reviewUrl || pageUrl
            });
        }
    }
    return [...deduped.values()];
}
function makeIndependentReviewSource(record, platform, pageUrl, companyName) {
    const reviewText = cleanText(record.text || "", 7000);
    if (reviewText.length < 70) return null;
    const reviewUrl = normalizeUrl(record.reviewUrl || "", pageUrl) || pageUrl;
    const reviewId = String(record.reviewId || stableReviewHash(`${platform.id}|${record.productName || ""}|${record.title || ""}|${reviewText}`));
    const reviewPermalinkStatus = reviewUrl !== normalizeUrl(pageUrl) ? "individual_review_url" : record.reviewLocator ? "source_page_with_record_locator" : "source_page_only_no_individual_locator";
    const reviewCollectedAt = new Date().toISOString();
    const title = cleanText(record.title || `${record.productName || companyName} customer review`, 300);
    const evidenceValue = [
        title,
        record.productName ? `Product: ${record.productName}` : "",
        record.rating !== null && record.rating !== undefined ? `Rating: ${record.rating}${record.ratingScale ? ` (${record.ratingScale})` : ""}` : "",
        record.date ? `Review date: ${record.date}` : "",
        record.reviewer?.name ? `Reviewer: ${record.reviewer.name}` : "",
        record.reviewer?.jobTitle ? `Role: ${record.reviewer.jobTitle}` : "",
        record.reviewer?.company ? `Reviewer company: ${record.reviewer.company}` : "",
        record.reviewer?.companySize ? `Reviewer company size: ${record.reviewer.companySize}` : "",
        record.reviewer?.industry ? `Reviewer industry: ${record.reviewer.industry}` : "",
        record.reviewer?.department ? `Reviewer department: ${record.reviewer.department}` : "",
        record.text,
        record.pros ? `Pros: ${record.pros}` : "",
        record.cons ? `Cons: ${record.cons}` : "",
        record.likelihoodToRecommend ? `Likelihood to recommend: ${record.likelihoodToRecommend}` : "",
        ...(record.roi || []).map(item => `Reported ROI: ${item}`),
        ...(record.platformData?.featureRatings || []).slice(0, 20).map(item => `Feature rating — ${item.name}: ${item.rating}`)
    ].filter(Boolean).join("\n\n");
    const crossPlatformFingerprint = stableReviewHash(`${String(record.productName || "").toLowerCase()}|${title.toLowerCase()}|${reviewText.slice(0, 1200).toLowerCase()}`);
    return {
        requestedUrl: pageUrl,
        sourceUrl: reviewUrl,
        finalUrl: pageUrl,
        canonicalUrl: reviewUrl,
        platform: platform.id,
        sourcePlatform: platform.id,
        detectedSourcePlatform: platform.id,
        status: 200,
        statusText: "OK",
        title,
        description: cleanText(reviewText, 800),
        visibleText: evidenceValue,
        socialLinks: [],
        links: [reviewUrl],
        headings: [title],
        posts: [],
        articles: [],
        contentCandidates: [],
        contentLength: evidenceValue.length,
        sourceRole: "independent_customer_review",
        sourceId: `review:${platform.id}:${reviewId}`,
        evidenceKind: "customer_review",
        firstParty: false,
        domainRelationship: "third_party_review_platform",
        independenceStatus: "third_party_review_platform_review_origin_not_independently_audited",
        sourceDomain: platform.host,
        reviewPlatform: platform.id,
        reviewId,
        reviewProductName: record.productName || null,
        reviewVendorName: companyName || null,
        reviewDate: record.date || null,
        reviewRating: record.rating ?? null,
        reviewRatingScale: record.ratingScale || null,
        reviewTitle: title,
        reviewText,
        reviewPros: record.pros || null,
        reviewCons: record.cons || null,
        reviewReviewer: record.reviewer || {},
        reviewRatingOriginal: record.ratingOriginal ?? null,
        reviewRecommendationScore: record.recommendationScore ?? null,
        reviewLikelihoodToRecommend: record.likelihoodToRecommend || null,
        reviewYearsExperience: record.yearsExperience ?? null,
        reviewRoi: record.roi || [],
        reviewPlatformData: record.platformData || null,
        reviewIncentivized: record.incentivized ?? null,
        reviewVerified: record.verified ?? null,
        reviewSourceLabel: record.sourceLabel || null,
        reviewExtractionMethod: record.extractionMethod || "unknown",
        reviewListPageUrl: pageUrl,
        reviewUrl,
        reviewSourcePageUrl: normalizeUrl(pageUrl) || pageUrl,
        reviewPermalinkStatus,
        reviewLocator: record.reviewLocator || null,
        reviewIdOrigin: record.reviewIdOrigin || "stable_content_fingerprint",
        reviewTraceabilityStatus: "source_page_fetched_review_record_extracted",
        reviewProductIdentityStatus: record.productIdentityStatus || "unverified",
        reviewProductIdentityBasis: record.productIdentityBasis || null,
        reviewCompanyWebsiteIdentityStatus: record.companyWebsiteIdentityStatus || null,
        reviewCompanyWebsiteDomain: record.companyWebsiteDomain || null,
        reviewCollectedAt,
        reviewPageTitle: record.pageTitle || null,
        reviewFingerprint: crossPlatformFingerprint,
        publicEvidence: [{
            type: "independent-customer-review",
            sourceUrl: reviewUrl,
            sourcePageUrl: normalizeUrl(pageUrl) || pageUrl,
            locator: record.reviewLocator || null,
            reviewId,
            productIdentityStatus: record.productIdentityStatus || "unverified",
            companyWebsiteIdentityStatus: record.companyWebsiteIdentityStatus || null,
            companyWebsiteDomain: record.companyWebsiteDomain || null,
            collectedAt: reviewCollectedAt,
            value: evidenceValue
        }],
        fetchTimestamp: reviewCollectedAt
    };
}

function buildIndependentReviewTarget(rootSource = {}, websiteSources = [], rootUrl = "") {
    const identity = derivePublicSubject(rootSource || {}, rootUrl);
    const hostName = identity.hostLabel || identity.subject || "";
    const productEvidence = discoverWebsiteProductCandidates(websiteSources, rootSource, rootUrl);
    const productNames = productEvidence.slice(0, 5).map(item => item.name);
    let submittedProductName = "";
    let explicitProductPath = false;
    let pathname = "";
    try { pathname = new URL(rootUrl).pathname || "/"; } catch {}
    const productRoute = pathname.match(/\/(?:products?|software|apps?)\/([^/?#]+)(?:\/|$)/i);
    if (productRoute?.[1]) {
        const slug = decodeURIComponent(productRoute[1]).replace(/[-_]+/g, " ").trim();
        if (slug && !isGenericProductName(slug)) {
            explicitProductPath = true;
            submittedProductName = slug.replace(/\b\w/g, char => char.toUpperCase());
        }
    }
    if (explicitProductPath) {
        const exactRootCandidate = productEvidence.find(item => normalizeProductIdentityText(item.name, hostName) === normalizeProductIdentityText(submittedProductName, hostName));
        submittedProductName = exactRootCandidate?.name || submittedProductName;
    }
    const scope = explicitProductPath ? "product_page" : "company_website";
    const finalProducts = explicitProductPath ? [submittedProductName] : productNames;
    return {
        scope,
        rootUrl: normalizeUrl(rootUrl) || rootUrl,
        websiteHost: normalizeReviewHost(rootUrl),
        vendorName: hostName,
        productNames: finalProducts,
        productNameEvidence: productEvidence.slice(0, 8),
        submittedProductName: explicitProductPath ? submittedProductName : null
    };
}

// A Capterra URL is eligible only when its real product ID/review path is
// present and its product slug/title matches a first-party product identity.
// Search results are discovery leads; the original Capterra URL is preserved.
function buildVerifiedCapterraProductCandidate(hit = {}, target = {}, sourceType = "capterra_native_search") {
    let parsed;
    try { parsed = new URL(String(hit?.url || "")); } catch { return null; }
    if (!/(^|\.)capterra\.com$/i.test(parsed.hostname)) return null;
    if (!/^\/p\/\d+\/[^/]+\/reviews?\/?$/i.test(parsed.pathname)) return null;

    const pathParts = parsed.pathname.split("/").filter(Boolean);
    let slug = pathParts[2] || "";
    try { slug = decodeURIComponent(slug); } catch { /* keep raw slug */ }
    slug = slug.replace(/[-_]+/g, " ").trim();
    const normalizedSlug = normalizeProductIdentityText(slug, "");
    const normalizedTitle = normalizeProductIdentityText(hit?.title || "", "");
    const expectedProducts = [
        ...(Array.isArray(target?.productNames) ? target.productNames : []),
        ...(target?.submittedProductName ? [target.submittedProductName] : [])
    ].map(value => String(value || "").trim()).filter(Boolean);

    for (const productName of expectedProducts) {
        const expected = normalizeProductIdentityText(productName, "");
        if (!expected || expected.length < 3) continue;
        const exactSlug = expected === normalizedSlug;
        const exactTitle = expected === normalizedTitle;
        const titleContainsProduct = normalizedTitle.startsWith(`${expected} `) || normalizedTitle.includes(` ${expected} `);
        const slugContainsProduct = normalizedSlug.startsWith(`${expected} `) || normalizedSlug.includes(` ${expected} `);
        if (!(exactSlug || exactTitle || titleContainsProduct || slugContainsProduct)) continue;
        return {
            url: `https://www.capterra.com${parsed.pathname.replace(/\/$/, "")}/`,
            productName,
            matchedAgainst: expected,
            identityMatch: "first_party_product_name_matches_capterra_product_slug_or_title",
            discoveryOrigin: hit?.discoveryOrigin || sourceType,
            discoverySourceType: sourceType,
            sourceResultTitle: String(hit?.title || "").slice(0, 300) || null
        };
    }
    return null;
}

function discoverFirstPartyCapterraLinks(websiteSources = [], target = {}) {
    const candidates = [];
    for (const source of Array.isArray(websiteSources) ? websiteSources : []) {
        if (!source || source.fetchFailure) continue;
        const sourceUrl = source.sourceUrl || source.canonicalUrl || "";
        if (!sourceUrl || !isSameHost(sourceUrl, target.rootUrl || "")) continue;
        const links = [
            ...(Array.isArray(source.linkTexts) ? source.linkTexts : []),
            ...(Array.isArray(source.links) ? source.links.map(url => ({ url, text: "" })) : [])
        ];
        for (const link of links) {
            const url = typeof link === "string" ? link : link?.url || link?.href || "";
            if (!url) continue;
            const candidate = buildVerifiedCapterraProductCandidate({
                url, title: typeof link === "object" ? link.text || link.title || "" : "",
                discoveryOrigin: "first_party_website_outbound_link"
            }, target, "first_party_website_outbound_link");
            if (candidate) candidates.push(candidate);
        }
    }
    const unique = new Map(candidates.map(item => [item.url, item]));
    return [...unique.values()].slice(0, 3);
}

async function discoverCapterraProductsViaSearchEngines(target = {}) {
    const productNames = [
        ...(Array.isArray(target.productNames) ? target.productNames : []),
        ...(target.submittedProductName ? [target.submittedProductName] : [])
    ].map(value => String(value || "").trim()).filter(Boolean);
    const diagnostics = { enabled: true, queries: [], providerCounts: {}, providerErrors: {}, candidateCount: 0 };
    if (!productNames.length) {
        diagnostics.enabled = false;
        diagnostics.reason = "NO_FIRST_PARTY_PRODUCT_IDENTITY";
        return { hits: [], candidates: [], diagnostics };
    }

    // Keep this fallback bounded: one product query initially; a second product
    // is searched only if the first query yields no verified Capterra URL.
    const productQueries = productNames.slice(0, 2);
    const providers = [
        ["duckduckgo", searchWithDuckDuckGo],
        ["bing", searchWithBingHtml],
        ["google", searchWithGoogleHtml]
    ];
    const allHits = [];
    for (const productName of productQueries) {
        const query = `site:capterra.com/p/ \"${productName.replace(/[\"\\]/g, " ")}\" reviews`;
        diagnostics.queries.push(query);
        const results = await Promise.allSettled(providers.map(([, search]) => search(query)));
        results.forEach((result, index) => {
            const provider = providers[index][0];
            if (result.status === "fulfilled") {
                diagnostics.providerCounts[provider] = (diagnostics.providerCounts[provider] || 0) + result.value.length;
                allHits.push(...result.value.map(hit => ({ ...hit, discoveryOrigin: "three_search_engine_capterra_fallback" })));
            } else {
                diagnostics.providerErrors[provider] = (diagnostics.providerErrors[provider] || 0) + 1;
            }
        });
        const candidates = allHits
            .map(hit => buildVerifiedCapterraProductCandidate(hit, target, "three_search_engine_capterra_fallback"))
            .filter(Boolean);
        if (candidates.length) break;
    }
    const hitMap = new Map();
    for (const hit of allHits) {
        const candidate = buildVerifiedCapterraProductCandidate(hit, target, "three_search_engine_capterra_fallback");
        if (candidate && !hitMap.has(candidate.url)) hitMap.set(candidate.url, { ...hit, url: candidate.url, productCandidate: candidate });
    }
    const hits = [...hitMap.values()].slice(0, MAX_REVIEW_SEARCH_HITS_PER_PLATFORM);
    diagnostics.candidateCount = hits.length;
    return { hits, candidates: hits.map(hit => hit.productCandidate), diagnostics };
}

async function discoverIndependentCustomerReviews(rootSource, websiteSources, rootUrl) {
    const target = buildIndependentReviewTarget(rootSource || {}, websiteSources, rootUrl);
    const vendorName = target.vendorName || "";
    const productNames = target.productNames || [];
    const diagnostics = {
        enabled: true,
        discoveryArchitecture: "platform_native_review_adapters_with_capterra_search_fallback",
        searchEngineDependency: true,
        searchEngineScope: "capterra_product_url_fallback_only_after_native_candidate_miss",
        platformsEvaluated: INDEPENDENT_REVIEW_PLATFORMS.map(platform => platform.id),
        targetScope: target.scope,
        submittedWebsiteDomain: target.websiteHost || null,
        vendorName,
        submittedProductName: target.submittedProductName || null,
        productDiscoveryStatus: productNames.length ? "products_identified_from_strong_first_party_signals" : "no_strong_first_party_product_identity",
        productNames,
        vendorNameMaySeedExactCapterraProductMatch: !!vendorName,
        productNameEvidence: target.productNameEvidence,
        productIdentityInputAudit: {
            firstPartyWebsiteSourceCount: (Array.isArray(websiteSources) ? websiteSources : []).filter(source => source && !source.fetchFailure && isSameHost(source.sourceUrl || source.canonicalUrl || "", rootUrl)).length,
            productCandidateCountReturned: target.productNameEvidence.length,
            productCandidates: target.productNameEvidence.slice(0, 8),
            rootPageTitle: cleanText(rootSource?.title || rootSource?.ogTitle || "", 240) || null,
            rootPageDescriptionPresent: !!String(rootSource?.description || "").trim(),
            rootPageHeadingCount: Array.isArray(rootSource?.headings) ? rootSource.headings.length : 0,
            rootPageVisibleTextChars: String(rootSource?.visibleText || rootSource?.content || "").length
        },
        targetPerPlatform: INDEPENDENT_REVIEW_TARGET_PER_PLATFORM,
        maxActivePlatforms: MAX_ACTIVE_REVIEW_PLATFORMS,
        platforms: {},
        activePlatforms: [],
        totalReviewSources: 0,
        status: "running"
    };

    if (!target.websiteHost) {
        diagnostics.status = "submitted_website_identity_unavailable";
        for (const platform of INDEPENDENT_REVIEW_PLATFORMS) {
            diagnostics.platforms[platform.id] = { retainedReviewCount: 0, selectedForInvestigation: false, status: "not_run_invalid_target_domain" };
        }
        console.log("PCF_INDEPENDENT_REVIEW_DISCOVERY", JSON.stringify(diagnostics, null, 2));
        return { sources: [], diagnostics };
    }

    // Capterra product discovery uses three bounded routes in order: an exact
    // first-party outbound review link, Capterra's native search, then a bounded
    // Google/Bing/DuckDuckGo fallback for an exact first-party product name.
    // Search snippets are never evidence; only exact Capterra product review URLs
    // with a matching first-party product identity are handed to CEB.
    const platformSearches = await mapWithConcurrency(INDEPENDENT_REVIEW_PLATFORMS, 4, async platform => {
        try {
            const result = await searchIndependentReviewPlatform(platform, target);
            let platformReviewCandidates = [];
            let reviewHits = Array.isArray(result.hits) ? [...result.hits] : [];
            let searchEngineFallback = null;

            if (platform.id === "capterra") {
                const firstPartyCandidates = discoverFirstPartyCapterraLinks(websiteSources, target);
                platformReviewCandidates = reviewHits
                    .map(hit => buildVerifiedCapterraProductCandidate(hit, target, "capterra_native_search"))
                    .filter(Boolean);

                if (!platformReviewCandidates.length && !firstPartyCandidates.length) {
                    searchEngineFallback = await discoverCapterraProductsViaSearchEngines(target);
                    for (const hit of searchEngineFallback.hits) reviewHits.push(hit);
                }
                platformReviewCandidates = [
                    ...firstPartyCandidates,
                    ...platformReviewCandidates,
                    ...(searchEngineFallback?.candidates || [])
                ];

                // Preserve order and one URL per product. First-party outbound
                // links take precedence over native/search-engine discoveries.
                const candidateMap = new Map();
                for (const candidate of platformReviewCandidates) {
                    if (candidate?.url && !candidateMap.has(candidate.url)) candidateMap.set(candidate.url, candidate);
                }
                platformReviewCandidates = [...candidateMap.values()].slice(0, 3);

                const hitMap = new Map();
                for (const hit of reviewHits) {
                    const url = normalizeUrl(hit?.url || "");
                    if (url && !hitMap.has(url)) hitMap.set(url, hit);
                }
                for (const candidate of platformReviewCandidates) {
                    if (!hitMap.has(candidate.url)) hitMap.set(candidate.url, {
                        url: candidate.url, title: candidate.productName, snippet: "First-party-linked or identity-matched Capterra product review page",
                        discoveryOrigin: candidate.discoveryOrigin, productCandidate: candidate
                    });
                }
                reviewHits = [...hitMap.values()];
            }

            diagnostics.platforms[platform.id] = {
                queries: result.queries,
                discoveryStatus: platform.id === "capterra" && platformReviewCandidates.length
                    ? "verified_capterra_product_review_url_found"
                    : (result.discoveryStatus || "native_discovery_no_candidates"),
                discoveryPageCount: Number(result.discoveryPageCount || 0),
                discoveryPages: Array.isArray(result.discoveryPages) ? result.discoveryPages : [],
                searchHitCount: reviewHits.length,
                ...(platform.id === "capterra" ? {
                    reviewProductCandidates: platformReviewCandidates,
                    firstPartyReviewLinkCandidateCount: discoverFirstPartyCapterraLinks(websiteSources, target).length,
                    searchEngineFallback: searchEngineFallback?.diagnostics || {
                        enabled: false,
                        reason: firstPartyCandidates.length ? "first_party_outbound_review_link_found" : "native_candidate_found"
                    }
                } : {}),
                nativeDiscoveryErrors: result.providerErrors,
                nativeDiscoveryAttempts: result.providerAttempts,
                fetchedPageCount: 0,
                extractedReviewCount: 0,
                productMismatchCount: 0,
                retainedReviewCount: 0,
                selectedForInvestigation: false,
                status: platformReviewCandidates.length && platform.id === "capterra"
                    ? "verified_product_review_candidates_found"
                    : (reviewHits.length ? "native_discovery_candidates_found" : (result.discoveryStatus || "native_discovery_no_candidates"))
            };
            return { platform, hits: reviewHits };
        } catch (error) {
            diagnostics.platforms[platform.id] = {
                searchHitCount: 0,
                fetchedPageCount: 0,
                extractedReviewCount: 0,
                productMismatchCount: 0,
                retainedReviewCount: 0,
                selectedForInvestigation: false,
                status: "native_discovery_failed",
                error: error?.message || String(error)
            };
            return { platform, hits: [] };
        }
    });

    const jobs = platformSearches.flatMap(({ platform, hits }) =>
        hits.slice(0, MAX_REVIEW_PAGES_FETCHED_PER_PLATFORM).map(hit => ({ platform, hit }))
    );
    const fetched = await mapWithConcurrency(jobs, REVIEW_FETCH_CONCURRENCY, async ({ platform, hit }) => {
        const url = normalizeUrl(hit.url || "");
        if (!url || !isPublicHttpUrl(url)) return { platform: platform.id, url, error: "INVALID_OR_NON_PUBLIC_REVIEW_URL", records: [], productMismatchCount: 0 };
        try {
            const response = await fetchPublicUrlWithRedirects(url, {
                method: "GET",
                headers: {
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
                    "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
                    "Accept-Language": "en-US,en;q=0.8"
                }
            }, REVIEW_PAGE_TIMEOUT_MS);
            if (!response.ok) return { platform: platform.id, url, error: `HTTP_${response.status}`, records: [], productMismatchCount: 0 };
            const finalUrl = normalizeUrl(response.url || url);
            if (!finalUrl || getReviewPlatformForUrl(finalUrl)?.id !== platform.id) return { platform: platform.id, url, error: "PLATFORM_REDIRECT_MISMATCH", records: [], productMismatchCount: 0 };
            const contentType = String(response.headers?.get?.("content-type") || "").toLowerCase();
            if (contentType && !/(text\/html|application\/xhtml\+xml|text\/plain)/i.test(contentType)) return { platform: platform.id, url, error: "NON_HTML_CONTENT", records: [], productMismatchCount: 0 };
            const html = await response.text();
            const pageTitle = extractTitle(html) || hit.title || "";
            const pageSource = buildSource({ url, response, html });
            const failure = detectPageCollectionFailure({ requestedUrl: url, response, source: pageSource });
            if (failure) return { platform: platform.id, url, error: failure.reasonCode, records: [], productMismatchCount: 0 };
            const audit = {};
            const records = extractIndependentReviewRecords(html, finalUrl, platform, pageTitle, productNames, vendorName, audit, target);
            return {
                platform: platform.id, url: finalUrl, pageTitle, records,
                pageTextLength: pageSource.visibleText.length,
                websiteIdentityVerified: !!audit.websiteIdentityVerified,
                productMismatchCount: audit.productMismatchCount || 0,
                candidateRecordCount: audit.candidateRecordCount || 0,
                rejectedReviewRecords: audit.rejectedReviewRecords || []
            };
        } catch (error) {
            return { platform: platform.id, url, error: error?.message || String(error), records: [], productMismatchCount: 0 };
        }
    });

    const allSources = [];
    for (const platform of INDEPENDENT_REVIEW_PLATFORMS) {
        const platformResults = fetched.filter(item => item?.platform === platform.id);
        const diag = diagnostics.platforms[platform.id] || (diagnostics.platforms[platform.id] = {});
        diag.fetchedPageCount = platformResults.filter(item => !item.error).length;
        diag.failedPageCount = platformResults.filter(item => item.error).length;
        diag.pageErrors = platformResults.filter(item => item.error).map(item => ({ url: item.url, error: item.error })).slice(0, 8);
        diag.verifiedWebsitePageCount = platformResults.filter(item => item.websiteIdentityVerified).length;
        diag.productMismatchCount = platformResults.reduce((sum, item) => sum + Number(item?.productMismatchCount || 0), 0);
        diag.rejectedReviewRecords = platformResults
            .flatMap(item => Array.isArray(item?.rejectedReviewRecords) ? item.rejectedReviewRecords : [])
            .slice(0, 30);
        const candidates = [];
        for (const page of platformResults) {
            if (page.error) continue;
            for (const record of page.records || []) candidates.push({ record: { ...record, pageTitle: page.pageTitle }, pageUrl: page.url });
        }
        diag.extractedReviewCount = candidates.length;
        const seenReviewKeys = new Set();
        const pageSources = [];
        for (const candidate of candidates) {
            const source = makeIndependentReviewSource(candidate.record, platform, candidate.pageUrl, vendorName);
            if (!source) continue;
            const key = `${platform.id}|${source.reviewId}|${source.reviewFingerprint}`;
            if (seenReviewKeys.has(key)) continue;
            seenReviewKeys.add(key);
            pageSources.push(source);
            if (pageSources.length >= INDEPENDENT_REVIEW_TARGET_PER_PLATFORM) break;
        }
        diag.retainedReviewCount = pageSources.length;
        const nativeDiscoveryFailedCount = Object.values(diag.nativeDiscoveryErrors || {}).reduce((sum, errors) => sum + (Array.isArray(errors) ? errors.length : 0), 0);
        diag.nativeDiscoveryFailedCount = nativeDiscoveryFailedCount;
        const nativeDiscoveryAttemptsCount = Array.isArray(diag.discoveryPages) ? diag.discoveryPages.length : 0;
        const nativeDiscoveryComplete = nativeDiscoveryAttemptsCount > 0
            ? diag.discoveryPageCount === nativeDiscoveryAttemptsCount && nativeDiscoveryFailedCount === 0
            : diag.discoveryPageCount > 0 && nativeDiscoveryFailedCount === 0;
        diag.completeAccessible = nativeDiscoveryComplete && diag.searchHitCount > 0 && diag.failedPageCount === 0 && diag.fetchedPageCount > 0 && diag.verifiedWebsitePageCount === diag.fetchedPageCount && diag.retainedReviewCount > 0;
        diag.status = diag.completeAccessible
            ? "complete_accessible_exact_website_match"
            : diag.retainedReviewCount > 0
                ? "partial_access_or_match_not_eligible"
                : diag.verifiedWebsitePageCount > 0
                    ? "website_matched_but_no_review_records"
                    : diag.fetchedPageCount > 0
                        ? "platform_page_fetched_but_target_website_unverified"
                        : diag.searchHitCount > 0
                            ? "review_pages_unavailable"
                            : (diag.discoveryStatus || "native_discovery_no_matching_pages");
        diag._candidateSources = pageSources;
    }

    // Select only the three strongest platforms that passed all public-access
    // and exact-domain checks. A platform with a blocked candidate page is not
    // considered completely accessible for this investigation.
    const eligiblePlatforms = INDEPENDENT_REVIEW_PLATFORMS
        .map(platform => ({ platform, diag: diagnostics.platforms[platform.id] }))
        .filter(item => item.diag?.completeAccessible)
        .sort((a, b) => (b.diag.retainedReviewCount - a.diag.retainedReviewCount) || (b.diag.extractedReviewCount - a.diag.extractedReviewCount));
    const selected = eligiblePlatforms.slice(0, MAX_ACTIVE_REVIEW_PLATFORMS);
    const selectedIds = new Set(selected.map(item => item.platform.id));
    for (const platform of INDEPENDENT_REVIEW_PLATFORMS) {
        const diag = diagnostics.platforms[platform.id] || {};
        diag.selectedForInvestigation = selectedIds.has(platform.id);
        if (diag.completeAccessible && !diag.selectedForInvestigation) diag.status = "complete_accessible_exact_match_not_selected_top_three";
        if (diag.selectedForInvestigation) allSources.push(...(diag._candidateSources || []));
        delete diag._candidateSources;
    }

    // Mark repeated customer text across platforms so syndicated copies are
    // not interpreted downstream as independent customer confirmations.
    const fingerprintPlatforms = new Map();
    for (const source of allSources) {
        const set = fingerprintPlatforms.get(source.reviewFingerprint) || new Set();
        set.add(source.reviewPlatform);
        fingerprintPlatforms.set(source.reviewFingerprint, set);
    }
    for (const source of allSources) {
        const platforms = [...(fingerprintPlatforms.get(source.reviewFingerprint) || [])];
        source.crossPlatformDuplicate = platforms.length > 1;
        source.crossPlatformReviewCount = platforms.length;
    }

    diagnostics.activePlatforms = selected.map(item => item.platform.id);
    diagnostics.totalReviewSources = allSources.length;
    diagnostics.rejectedReviewCount = INDEPENDENT_REVIEW_PLATFORMS.reduce((sum, platform) => sum + Number(diagnostics.platforms[platform.id]?.productMismatchCount || 0), 0);
    diagnostics.rejectedReviewDumpCount = INDEPENDENT_REVIEW_PLATFORMS.reduce((sum, platform) => sum + (diagnostics.platforms[platform.id]?.rejectedReviewRecords?.length || 0), 0);
    diagnostics.status = selected.length === 3
        ? "three_complete_accessible_exact_match_platforms_selected"
        : selected.length
            ? `${selected.length}_complete_accessible_exact_match_platforms_selected`
            : "no_platform_passed_complete_access_and_exact_website_match";
    console.log("PCF_INDEPENDENT_REVIEW_DISCOVERY", JSON.stringify(diagnostics, null, 2));
    return { sources: allSources.slice(0, MAX_INDEPENDENT_REVIEW_SOURCES), diagnostics };
}

function similarityTokens(source = {}) {
    const text = `${source?.title || ""} ${source?.description || ""} ${source?.visibleText || ""}`.toLowerCase();
    const stop = new Set(["the", "and", "for", "that", "this", "with", "from", "have", "has", "are", "was", "were", "will", "your", "you", "our", "their", "they", "them", "about", "into", "also", "than", "then", "but", "not", "all", "can", "its", "who", "what", "when", "where", "how", "why", "which", "while", "more", "most", "other", "over", "under", "after", "before", "such", "each", "per", "via", "www", "http", "https", "com"]);
    return new Set(text.match(/[a-z0-9]{3,}/g)?.filter(token => !stop.has(token)) || []);
}

function removeSearchDuplicatesAgainstFirstParty(externalSources = [], firstPartySources = [], rootUrl = "") {
    const referenceSources = (Array.isArray(firstPartySources) ? firstPartySources : [])
        .filter(source => !source?.fetchFailure && isSameHost(source?.sourceUrl || source?.canonicalUrl || "", rootUrl) && String(source?.visibleText || "").length >= 450);
    const referenceTokens = referenceSources.map(source => ({ source, tokens: similarityTokens(source) }))
        .filter(item => item.tokens.size >= 25);
    const kept = [];
    const duplicateAudit = [];
    for (const source of Array.isArray(externalSources) ? externalSources : []) {
        const tokens = similarityTokens(source);
        let duplicateOf = null;
        if (tokens.size >= 25) {
            for (const reference of referenceTokens) {
                let intersection = 0;
                for (const token of tokens) if (reference.tokens.has(token)) intersection++;
                const smaller = Math.min(tokens.size, reference.tokens.size);
                const containment = smaller ? intersection / smaller : 0;
                const union = tokens.size + reference.tokens.size - intersection;
                const jaccard = union ? intersection / union : 0;
                if (containment >= 0.94 || jaccard >= 0.88) {
                    duplicateOf = reference.source?.sourceUrl || reference.source?.canonicalUrl || null;
                    break;
                }
            }
        }
        if (duplicateOf) duplicateAudit.push({ sourceUrl: source.sourceUrl || null, duplicateOf });
        else kept.push(source);
    }
    return { sources: kept, duplicateAudit };
}


function shouldQueueUrl(url, websiteRootUrl) {
    if (!url || !websiteRootUrl) return false;

    const platform = detectPlatform(url);

    // PCF may use a LinkedIn profile only as a discovery seed. Once a single
    // website URL is identified, crawl only that website's host; never crawl
    // arbitrary external domains or social-platform links from the profile.
    if (platform !== "website") return false;
    if (!isSameHost(url, websiteRootUrl)) return false;
    if (isLegalUrl(url)) return false;
    if (/\.(?:css|js|mjs|map|png|jpg|jpeg|gif|webp|svg|ico|woff2?|ttf|eot|mp4|mp3|wav|zip|rar|7z|pdf)$/i.test(url)) return false;

    return true;
}

function unwrapLinkedInOutboundUrl(rawUrl, profileUrl) {
    let candidate = normalizeUrl(rawUrl, profileUrl);
    if (!candidate) return "";

    // LinkedIn wraps external website links in /redir/redirect?url=...
    // Unwrap those links without fetching or trusting any LinkedIn tracking data.
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const parsed = new URL(candidate);
            if (!/\.linkedin\.com$/i.test(parsed.hostname) || !/\/redir\/redirect\/?$/i.test(parsed.pathname)) break;
            const outbound = parsed.searchParams.get("url") || parsed.searchParams.get("target") || "";
            if (!outbound) break;
            candidate = normalizeUrl(outbound, profileUrl);
            if (!candidate) return "";
        } catch {
            return "";
        }
    }

    return detectPlatform(candidate) === "website" ? candidate : "";
}

function discoverWebsiteUrlFromLinkedInHtml(html = "", profileUrl = "") {
    const candidates = [];
    const anchorPattern = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let match;

    while ((match = anchorPattern.exec(String(html))) && candidates.length < MAX_LINKS) {
        const attributes = match[1] || "";
        const href = attributes.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1] || "";
        if (!href) continue;

        const label = decodeHtml([
            attributes.match(/\b(?:aria-label|title|data-control-name)\s*=\s*["']([^"']+)["']/i)?.[1] || "",
            stripTags(match[2] || "")
        ].join(" ")).replace(/\s+/g, " ").trim();
        const url = unwrapLinkedInOutboundUrl(href, profileUrl);
        if (!url) continue;

        candidates.push({ url, label });
    }

    const deduped = [...new Map(candidates.map(item => [item.url, item])).values()];
    if (!deduped.length) return { websiteUrl: "", candidates: [] };

    const labelled = deduped.filter(item => /\b(official\s+)?(company\s+)?website\b|\bweb\s*site\b|\bhomepage\b|\bportfolio\b|\bvisit\s+(my\s+)?site\b|\bcompany\s+site\b/i.test(item.label));
    const preferred = labelled.length ? labelled : deduped;
    const distinctHosts = [...new Set(preferred.map(item => {
        try { return new URL(item.url).hostname.replace(/^www\./i, "").toLowerCase(); }
        catch { return ""; }
    }).filter(Boolean))];

    // Do not guess when the profile exposes multiple equally plausible sites.
    if (distinctHosts.length !== 1) {
        return { websiteUrl: "", candidates: deduped.map(item => ({ url: item.url, label: item.label.slice(0, 120) })) };
    }

    return {
        websiteUrl: preferred[0].url,
        candidates: deduped.map(item => ({ url: item.url, label: item.label.slice(0, 120) }))
    };
}

function enqueueUrls(queue, urls, visited, websiteRootUrl) {
    const existing = new Set(queue);

    for (const url of urls) {
        const normalized = normalizeUrl(url, websiteRootUrl);
        if (!normalized) continue;
        if (visited.has(normalized)) continue;
        if (existing.has(normalized)) continue;
        if (!shouldQueueUrl(normalized, websiteRootUrl)) continue;

        queue.push(normalized);
        existing.add(normalized);
    }

    if (websiteRootUrl) sortQueue(queue, websiteRootUrl);
}

export async function acquirePublicContent({
    profileLinks = []
} = {}) {
    const requested = Array.isArray(profileLinks)
        ? profileLinks.map(value => normalizeUrl(value)).filter(Boolean)
        : [];
    // Keep the exact submitted URL for identity/compatibility, but use the
    // website origin as the first crawl target for website-primary requests.
    const rootUrl = requested[0] || "";
    const rootPlatform = detectPlatform(rootUrl);
    let requestedHostname = "";
    try { requestedHostname = new URL(rootUrl).hostname.toLowerCase(); } catch {}
    let websiteRootUrl = rootPlatform === "website" ? rootUrl : "";
    if (websiteRootUrl) {
        try {
            websiteRootUrl = new URL(websiteRootUrl).origin;
        } catch {}
    }
    console.log("PCF_PRIMARY_URL_CLASSIFICATION", JSON.stringify({
        submittedUrl: rootUrl || null,
        hostname: requestedHostname || null,
        classification: rootPlatform,
        websiteRootUrl: websiteRootUrl || null,
        exactSubmittedPagePreserved: !!rootUrl && rootPlatform === "website"
    }));
    const primaryFetchUrl = normalizeUrl(websiteRootUrl) || rootUrl;
    const queue = websiteRootUrl
        ? [websiteRootUrl, ...requested.filter(url => url !== websiteRootUrl)]
        : [...requested];
    const visited = new Set();
    const sources = [];
    const discoveredSitemaps = new Set();
    let sitemapSeeded = false;
    let websiteDiscovery = {
        enabled: rootPlatform === "linkedin",
        requestedLinkedInUrl: rootPlatform === "linkedin" ? rootUrl : null,
        websiteRootUrl: websiteRootUrl || null,
        candidateCount: 0,
        candidates: [],
        status: rootPlatform === "linkedin" ? "awaiting_profile_fetch" : "not_applicable"
    };

    // Preserve the existing website-primary route exactly. LinkedIn-primary
    // requests discover a website only after fetching the supplied profile.
    if (websiteRootUrl) {
        const sitemapUrls = await discoverSitemapUrls(websiteRootUrl);
        for (const sitemapUrl of sitemapUrls) discoveredSitemaps.add(sitemapUrl);
        enqueueUrls(queue, sitemapUrls, visited, websiteRootUrl);
        sitemapSeeded = true;
    }

    // Fetch the homepage first, while retaining every explicit submitted URL
    // immediately afterwards in its original order.
    if (websiteRootUrl) {
        const orderedTargets = [websiteRootUrl, ...requested.filter(url => url !== websiteRootUrl)];
        for (const requestedUrl of orderedTargets.reverse()) {
            const index = queue.indexOf(requestedUrl);
            if (index > -1) queue.splice(index, 1);
            queue.unshift(requestedUrl);
        }
    } else {
        for (const requestedUrl of requested.slice().reverse()) {
            const index = queue.indexOf(requestedUrl);
            if (index > -1) queue.splice(index, 1);
            queue.unshift(requestedUrl);
        }
    }

    while (queue.length > 0 && sources.length < MAX_FETCH_ATTEMPTS) {
        const rawUrl = queue.shift();
        const url = normalizeUrl(rawUrl, rootUrl);

        if (!url || visited.has(url)) continue;
        visited.add(url);

        try {
            const response = await fetchWithTimeout(url, {
                method: "GET",
                redirect: "follow",
                headers: {
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
                    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    "Accept-Language": "en-US,en;q=0.9"
                }
            });

            const html = await response.text();
            const source = buildSource({
                url,
                response,
                html
            });
            source.fetchFailure = detectPageCollectionFailure({
                requestedUrl: url,
                response,
                source
            });

            sources.push(source);

            // A LinkedIn profile is a discovery seed, not a website evidence
            // page. Extract its explicitly labelled external website link, then
            // crawl only that discovered website host.
            if (rootPlatform === "linkedin" && normalizeUrl(url) === normalizeUrl(rootUrl) && !source.fetchFailure) {
                const discovery = discoverWebsiteUrlFromLinkedInHtml(html, rootUrl);
                websiteDiscovery.candidateCount = discovery.candidates.length;
                websiteDiscovery.candidates = discovery.candidates.slice(0, 12);
                if (discovery.websiteUrl) {
                    websiteRootUrl = discovery.websiteUrl;
                    websiteDiscovery.websiteRootUrl = websiteRootUrl;
                    websiteDiscovery.status = "website_discovered";
                    queue.push(websiteRootUrl);
                    if (!sitemapSeeded) {
                        const sitemapUrls = await discoverSitemapUrls(websiteRootUrl);
                        for (const sitemapUrl of sitemapUrls) discoveredSitemaps.add(sitemapUrl);
                        enqueueUrls(queue, sitemapUrls, visited, websiteRootUrl);
                        sitemapSeeded = true;
                    }
                } else {
                    websiteDiscovery.status = discovery.candidates.length > 1
                        ? "ambiguous_website_links"
                        : "website_link_not_found";
                }
                console.log("PCF_LINKEDIN_WEBSITE_DISCOVERY", JSON.stringify(websiteDiscovery));
            }

            // When a LinkedIn outbound URL is a short redirect, use its final
            // public website origin as the crawl boundary after the first fetch.
            if (rootPlatform === "linkedin" && websiteRootUrl && source.platform === "website" && !isSameHost(source.sourceUrl, websiteRootUrl)) {
                websiteRootUrl = normalizeUrl(source.sourceUrl) || websiteRootUrl;
                websiteDiscovery.websiteRootUrl = websiteRootUrl;
            }

            // Never use links embedded in an error/login/challenge page as
            // crawl seeds. If the submitted primary URL fails, stop collection
            // immediately; failed secondary pages are skipped independently.
            if (source.fetchFailure) {
                if (normalizeUrl(url) === normalizeUrl(rootUrl)) break;
                continue;
            }

            // Discover more public links from a usable fetched source.
            enqueueUrls(
    queue,
    [
        ...(source.links || []),

        ...(source.socialLinks || []),

        ...(source.contentCandidates || [])
            .map(item => item?.url)
            .filter(Boolean),

        ...(source.articles || [])
            .map(item => item?.url)
            .filter(Boolean),

        ...(source.posts || [])
            .map(item => item?.url)
            .filter(Boolean)
    ],
    visited,
    websiteRootUrl || rootUrl
);
            // Sitemap discovery is seeded once for the root website.
            // Do not refetch the same sitemap set for every internal page.
            if (
                !sitemapSeeded &&
                source.platform === "website" &&
                websiteRootUrl &&
                isSameHost(source.sourceUrl, websiteRootUrl)
            ) {
                const sitemapUrls = await discoverSitemapUrls(source.sourceUrl);
                for (const sitemapUrl of sitemapUrls) discoveredSitemaps.add(sitemapUrl);
                enqueueUrls(queue, sitemapUrls, visited, websiteRootUrl);
                sitemapSeeded = true;
            }
        } catch (error) {
            const failedSource = {
                requestedUrl: url,
                sourceUrl: url,
                finalUrl: url,
                redirected: false,
                canonicalUrl: null,
                platform: detectPlatform(url),
                sourcePlatform: detectPlatform(url),
                status: 0,
                statusText: null,
                title: null,
                description: null,
                visibleText: "",
                socialLinks: [],
                links: [],
                headings: [],
                posts: [],
                articles: [],
                publicEvidence: [],
                contentCandidates: [],
                contentLength: 0,
                error: error?.name === "AbortError"
                    ? "Public source fetch timed out."
                    : (error?.message || "Public source fetch failed."),
                fetchTimestamp: new Date().toISOString()
            };
            failedSource.fetchFailure = detectPageCollectionFailure({
                requestedUrl: url,
                source: failedSource,
                fetchError: error
            });
            sources.push(failedSource);
        }
    }

    // Public-web discovery starts only after the submitted first-party site
    // has been fetched. Search hits are candidates; only successfully fetched
    // original pages are retained as evidence sources.
    // Normalize the root once before comparing it with fetched source URLs.
    // URL.origin omits the trailing slash, while normalizeUrl() adds it; an
    // unnormalized comparison made a successfully fetched homepage look absent
    // and incorrectly skipped public-web discovery.
    const webSearchRootUrl = normalizeUrl(
        websiteRootUrl || (rootPlatform === "website" ? rootUrl : "")
    ) || "";
    let webSearchDiscovery = {
        enabled: PCF_WEB_SEARCH_ENABLED && !!webSearchRootUrl,
        queries: [],
        providerResultCounts: {},
        providerErrors: {},
        candidateCount: 0,
        fetchedSourceCount: 0,
        duplicateCount: 0,
        duplicateAudit: []
    };

    const firstPartyRoot = webSearchRootUrl ? (sources.find(source => {
        const candidateUrls = [source?.requestedUrl, source?.sourceUrl, source?.canonicalUrl]
            .map(value => normalizeUrl(value || ""))
            .filter(Boolean);
        return candidateUrls.includes(webSearchRootUrl) && !source?.fetchFailure;
    }) || null) : null;

    const independentReviewPromise = webSearchDiscovery.enabled && firstPartyRoot
        ? discoverIndependentCustomerReviews(firstPartyRoot, sources, webSearchRootUrl).catch(error => ({
            sources: [],
            diagnostics: { enabled: true, status: "discovery_failed", error: error?.message || String(error), totalReviewSources: 0, platforms: {} }
        }))
        : Promise.resolve({
            sources: [],
            diagnostics: {
                enabled: false,
                status: "skipped",
                reason: !PCF_WEB_SEARCH_ENABLED ? "PCF_WEB_SEARCH_DISABLED" : "NO_DISCOVERED_WEBSITE_ROOT",
                totalReviewSources: 0,
                platforms: {}
            }
        });

    if (webSearchDiscovery.enabled && firstPartyRoot) {
        try {
            const discovered = await discoverPublicWebSearchHits(firstPartyRoot, webSearchRootUrl);
            const fetchedExternalSources = await fetchExternalSearchEvidence(discovered.hits, webSearchRootUrl);
            const deduplicated = removeSearchDuplicatesAgainstFirstParty(fetchedExternalSources, sources, webSearchRootUrl);
            sources.push(...deduplicated.sources);
            webSearchDiscovery = {
                ...webSearchDiscovery,
                queries: discovered.queries,
                providerResultCounts: discovered.providerCounts,
                providerErrors: discovered.providerErrors,
                candidateCount: discovered.hits.length,
                fetchedSourceCount: deduplicated.sources.length,
                duplicateCount: deduplicated.duplicateAudit.length,
                duplicateAudit: deduplicated.duplicateAudit
            };
            console.log("PCF_PUBLIC_WEB_SEARCH_COMPLETE", JSON.stringify({
                subject: derivePublicSubject(firstPartyRoot, rootUrl).subject,
                queryCount: webSearchDiscovery.queries.length,
                providers: webSearchDiscovery.providerResultCounts,
                providerErrors: webSearchDiscovery.providerErrors,
                candidateCount: webSearchDiscovery.candidateCount,
                pagesFetched: fetchedExternalSources.length,
                duplicatePagesRemoved: webSearchDiscovery.duplicateCount,
                externalPagesRetained: webSearchDiscovery.fetchedSourceCount
            }));
        } catch (error) {
            webSearchDiscovery.error = error?.message || String(error);
            console.warn("PCF_PUBLIC_WEB_SEARCH_FAILED", webSearchDiscovery.error);
        }
    } else {
        console.log("PCF_PUBLIC_WEB_SEARCH_SKIPPED", JSON.stringify({
            enabled: webSearchDiscovery.enabled,
            firstPartyRootAvailable: !!firstPartyRoot,
            webSearchRootUrl: webSearchRootUrl || null,
            reason: !PCF_WEB_SEARCH_ENABLED ? "PCF_WEB_SEARCH_DISABLED" : "NO_DISCOVERED_WEBSITE_ROOT"
        }));
    }

    const independentReviewResult = await independentReviewPromise;
    const independentReviewDiscovery = independentReviewResult?.diagnostics || {};
    // Only review records that passed the exact product/source/data identity
    // gate are exposed as evidence sources. Rejected candidates remain inside
    // independentReviewDiscovery diagnostics and are not appended to CEB.
    if (Array.isArray(independentReviewResult?.sources) && independentReviewResult.sources.length) {
        sources.push(...independentReviewResult.sources);
    }
    console.log("PCF_INDEPENDENT_REVIEW_SOURCE_APPEND", JSON.stringify({
        collectedReviewSources: independentReviewResult?.sources?.length || 0,
        targetPerPlatform: INDEPENDENT_REVIEW_TARGET_PER_PLATFORM,
        platformCounts: independentReviewDiscovery.platforms || {}
    }));
    console.log("PCF_CEB_REVIEW_DISCOVERY_EXPORT", JSON.stringify({
        vendorName: independentReviewDiscovery?.vendorName || null,
        productNames: Array.isArray(independentReviewDiscovery?.productNames) ? independentReviewDiscovery.productNames : [],
        capterraCandidateCount: Array.isArray(independentReviewDiscovery?.platforms?.capterra?.reviewProductCandidates)
            ? independentReviewDiscovery.platforms.capterra.reviewProductCandidates.length : 0,
        capterraDiscoveryStatus: independentReviewDiscovery?.platforms?.capterra?.discoveryStatus || null
    }));

    const finalSources = dedupeSources(sources);
    const matchesPrimaryUrl = source => {
        const sourceUrl = normalizeUrl(source?.requestedUrl || source?.sourceUrl || "");
        return sourceUrl === primaryFetchUrl || sourceUrl === rootUrl;
    };
    const primarySource =
        sources.find(source => matchesPrimaryUrl(source) && !source?.fetchFailure) ||
        sources.find(matchesPrimaryUrl) ||
        null;

    if (!primarySource) {
        const failure = buildCollectionFailure({
            requestedUrl: rootUrl,
            finalUrl: rootUrl,
            platform: detectPlatform(rootUrl),
            reasonCode: "PRIMARY_SOURCE_NOT_FETCHED",
            technicalDetail: "The submitted primary URL did not produce a fetch result."
        });
        console.warn("PCF_PRIMARY_INVESTIGATION_FAILED", JSON.stringify(failure));
        return {
            success: false,
            investigationFailure: true,
            failure,
            stage: "Public Content Fetcher",
            sourceCount: 0,
            originalSourceCount: sources.length,
            filteredSourceCount: 0,
            sources: []
        };
    }

    if (primarySource.fetchFailure) {
        console.warn("PCF_PRIMARY_INVESTIGATION_FAILED", JSON.stringify(primarySource.fetchFailure));
        return {
            success: false,
            investigationFailure: true,
            failure: primarySource.fetchFailure,
            stage: "Public Content Fetcher",
            sourceCount: 0,
            originalSourceCount: sources.length,
            filteredSourceCount: 0,
            sources: []
        };
    }

    const filteredEvidence = filterWebsiteEvidenceSources(
        finalSources,
        websiteRootUrl || rootUrl
    );

    console.log(
        "PCF_WEBSITE_POST_FILTRATION",
        JSON.stringify({
            originalSourceCount: filteredEvidence.originalSourceCount,
            websitePostCandidateCount: filteredEvidence.websitePostCandidateCount,
            websitePostSelectedCount: filteredEvidence.websitePostSelectedCount,
            externalWebSourceCount: filteredEvidence.externalWebSourceCount,
            firstPartyWebsiteSourceCount: filteredEvidence.firstPartyWebsiteSourceCount,
            independentReviewSourceCount: filteredEvidence.independentReviewSourceCount,
            independentReviewCountsByPlatform: filteredEvidence.independentReviewCountsByPlatform,
            independentReviewDiscovery,
            webSearchDiscovery,
            targetWebsitePageCount: MAX_SOURCES,
            websitePageCategoryCounts: filteredEvidence.websitePageCategoryCounts,
            maxFetchAttempts: MAX_FETCH_ATTEMPTS,
            filteredSourceCount: filteredEvidence.filteredSourceCount,
            filteredOutSourceCount: filteredEvidence.filteredOutSourceCount,
            filteredSourceUrls: filteredEvidence.filteredSourceUrls
        }, null, 2)
    );

    return {
        success: true,
        investigationFailure: false,
        primarySourceCollected: true,
        primarySourceUrl: rootUrl,
        stage: "Public Content Fetcher",
        sourceCount: filteredEvidence.filteredSourceCount,
        originalSourceCount: filteredEvidence.originalSourceCount,
        filteredSourceCount: filteredEvidence.filteredSourceCount,
        websitePostCandidateCount: filteredEvidence.websitePostCandidateCount,
        websitePostSelectedCount: filteredEvidence.websitePostSelectedCount,
        externalWebSourceCount: filteredEvidence.externalWebSourceCount,
        firstPartyWebsiteSourceCount: filteredEvidence.firstPartyWebsiteSourceCount,
        independentReviewSourceCount: filteredEvidence.independentReviewSourceCount,
        independentReviewCountsByPlatform: filteredEvidence.independentReviewCountsByPlatform,
        independentReviewDiscovery,
        webSearchDiscovery,
        websiteDiscovery,
        targetWebsitePageCount: MAX_SOURCES,
        websitePageCategoryCounts: filteredEvidence.websitePageCategoryCounts,
        maxFetchAttempts: MAX_FETCH_ATTEMPTS,
        filteredOutSourceCount: filteredEvidence.filteredOutSourceCount,
        discoveredSitemaps: [...discoveredSitemaps].slice(0, MAX_SITEMAPS),
        // Social links remain untouched on their original source objects.
        discoveredSocialLinks: filteredEvidence.discoveredSocialLinks,
        sources: filteredEvidence.sources
    };
}

export async function loadPublicContentFetcher(options = {}) {
    return acquirePublicContent(options);
}

export function validatePublicContent(content = {}) {
    if (!content || typeof content !== "object") {
        return {
            success: false,
            sources: []
        };
    }

    return {
        ...content,
        success: content.success !== false,
        sourceCount: Array.isArray(content.sources) ? content.sources.length : 0,
        sources: Array.isArray(content.sources) ? content.sources : []
    };
}

export function cleanPublicContent(content = {}) {

    if (!content || typeof content !== "object") {
        return {
            success: false,
            sources: []
        };
    }

    const sources = Array.isArray(content.sources)
        ? content.sources
        : [];

    return {
        ...content,
        sourceCount: sources.length,

        sources: sources.map(source => {

         /*   console.log(
                "CLEAN_BEFORE",
                JSON.stringify({
                    sourceUrl: source?.sourceUrl,
                    socialLinks: source?.socialLinks?.length || 0,
                    visibleText: source?.visibleText?.length || 0,
                    articles: source?.articles?.length || 0
                })
            );*/

            const cleanedSource = {
                ...source,

                title:
                    cleanText(
                        source?.title || "",
                        300
                    ) || null,

                description:
                    cleanText(
                        source?.description || "",
                        800
                    ) || null,

                visibleText:
                    cleanText(
                        source?.visibleText || "",
                        MAX_VISIBLE_TEXT
                    ),

                socialLinks: unique(
                    source?.socialLinks || [],
                    MAX_SOCIAL_LINKS,
                    source?.sourceUrl || ""
                ),

                links: unique(
                    source?.links || [],
                    MAX_LINKS,
                    source?.sourceUrl || ""
                ),

                headings: Array.isArray(
                    source?.headings
                )
                    ? source.headings
                        .map(item =>
                            cleanText(item, 240)
                        )
                        .filter(Boolean)
                        .slice(0, MAX_HEADINGS)
                    : [],

                posts: Array.isArray(
                    source?.posts
                )
                    ? source.posts.slice(
                        0,
                        MAX_POSTS
                    )
                    : [],

                articles: Array.isArray(
                    source?.articles
                )
                    ? source.articles.slice(
                        0,
                        MAX_ARTICLES
                    )
                    : [],

                contentCandidates: Array.isArray(
                    source?.contentCandidates
                )
                    ? source.contentCandidates.slice(
                        0,
                        MAX_CONTENT_LINKS
                    )
                    : [],

                publicEvidence: Array.isArray(
                    source?.publicEvidence
                )
                    ? source.publicEvidence.slice(
                        0,
                        MAX_EVIDENCE
                    )
                    : []
            };

       /*     console.log(
                "CLEAN_AFTER",
                JSON.stringify({
                    sourceUrl:
                        cleanedSource?.sourceUrl,
                    socialLinks:
                        cleanedSource?.socialLinks
                            ?.length || 0,
                    visibleText:
                        cleanedSource?.visibleText
                            ?.length || 0,
                    articles:
                        cleanedSource?.articles
                            ?.length || 0
                })
            );*/

            return cleanedSource;

        })
    };
}
export function extractPublicContent(content = {}) {
    const sources = Array.isArray(content?.sources) ? content.sources : [];
  console.log(
  "EXTRACT_START"
);
/*   console.log(
  "SOURCE_FIELD_SIZES",
  JSON.stringify(
    sources.map(source => ({
      url: source?.sourceUrl,

      visibleText:
        source?.visibleText?.length || 0,

      links:
        JSON.stringify(
          source?.links || []
        ).length,

      socialLinks:
        JSON.stringify(
          source?.socialLinks || []
        ).length,

      headings:
        JSON.stringify(
          source?.headings || []
        ).length,

      posts:
        JSON.stringify(
          source?.posts || []
        ).length,

      articles:
        JSON.stringify(
          source?.articles || []
        ).length,

      contentCandidates:
        JSON.stringify(
          source?.contentCandidates || []
        ).length,

      publicEvidence:
        JSON.stringify(
          source?.publicEvidence || []
        ).length
    })),
    null,
    2
  )
);
   console.log(
  "AFTER_SOURCE_FIELD_SIZES"
);
   console.log(
  "EXTRACT_SOURCES_CHARS",
  JSON.stringify(sources).length
);
    const source = sources[0] || {};
console.log(
  "EXTRACT_VISIBLE_TEXT",
  source?.visibleText?.length || 0
);
   console.log(
  "EXTRACT_END"
); */
    return {
    title: sources
        .map(s => s?.title || "")
        .join("\n"),

    description: sources
        .map(s => s?.description || "")
        .join("\n"),

    visibleText: sources
        .map(s => s?.visibleText || "")
        .join("\n\n"),

    socialLinks: sources.flatMap(
        s => Array.isArray(s?.socialLinks)
            ? s.socialLinks
            : []
    ),

    links: sources.flatMap(
        s => Array.isArray(s?.links)
            ? s.links
            : []
    ),

    headings: sources.flatMap(
        s => Array.isArray(s?.headings)
            ? s.headings
            : []
    ),

    posts: sources.flatMap(
        s => Array.isArray(s?.posts)
            ? s.posts
            : []
    ),

    articles: sources.flatMap(
        s => Array.isArray(s?.articles)
            ? s.articles
            : []
    ),

    publicEvidence: sources.flatMap(
        s => Array.isArray(s?.publicEvidence)
            ? s.publicEvidence
            : []
    ),

    canonicalUrl:
        sources[0]?.canonicalUrl || null,

    author:
        sources[0]?.author || null,

    publishedAt:
        sources[0]?.publishedAt || null,

    contentLength:
        sources.reduce(
            (sum, s) =>
                sum + (s?.contentLength || 0),
            0
        ),

    sourceCount: sources.length,

    sources
};
}

function buildContentInventoryPackage(sources = []) {
    const list = Array.isArray(sources) ? sources : [];
    return {
        sourceCount: list.length,
        originalSourceCount: list.length,
        contentCharacters: list.reduce((sum, source) => sum + String(source?.visibleText || "").length, 0),
        pages: list.map(source => ({
            url: source?.sourceUrl || source?.canonicalUrl || null,
            title: source?.title || null,
            pageCategory: source?.pageCategory || null,
            pageCategories: Array.isArray(source?.pageCategories) ? source.pageCategories : [],
            sourceRole: source?.sourceRole || null,
            sourcePlatform: source?.sourcePlatform || source?.platform || null,
            evidenceKind: source?.evidenceKind || null,
            reviewPlatform: source?.reviewPlatform || null,
            sourceId: source?.sourceId || null,
            reviewProductName: source?.reviewProductName || null,
            reviewVendorName: source?.reviewVendorName || null,
            reviewDate: source?.reviewDate || null,
            reviewRating: source?.reviewRating ?? null,
            reviewRatingScale: source?.reviewRatingScale || null,
            reviewReviewer: source?.reviewReviewer || null,
            reviewId: source?.reviewId || null,
            reviewIdOrigin: source?.reviewIdOrigin || null,
            reviewUrl: source?.reviewUrl || null,
            reviewSourcePageUrl: source?.reviewSourcePageUrl || null,
            reviewPermalinkStatus: source?.reviewPermalinkStatus || null,
            reviewLocator: source?.reviewLocator || null,
            reviewTraceabilityStatus: source?.reviewTraceabilityStatus || null,
            reviewProductIdentityStatus: source?.reviewProductIdentityStatus || null,
            reviewProductIdentityBasis: source?.reviewProductIdentityBasis || null,
            reviewCollectedAt: source?.reviewCollectedAt || null,
            contentCharacters: String(source?.visibleText || "").length
        }))
    };
}

export function buildPublicContentPackage(
    rawPackage = {},
    extractedPackage = {}
) {
   
    const sources = Array.isArray(rawPackage?.sources)
        ? rawPackage.sources
        : [];
const contentInventoryPackage = buildContentInventoryPackage(sources);
    const source = sources[0] || {};

    return {
        success: true,
       contentCompressionPackage: null,
       contentInventoryPackage,
        sourceUrl: source.sourceUrl || null,
        canonicalUrl: extractedPackage?.canonicalUrl || source.canonicalUrl || null,
        platform: source.platform || source.sourcePlatform || "unknown",
        sourcePlatform: source.sourcePlatform || source.platform || "unknown",
        title: extractedPackage?.title || source.title || "",
        description: extractedPackage?.description || source.description || "",
        visibleText: extractedPackage?.visibleText || source.visibleText || "",
        socialLinks: extractedPackage?.socialLinks || source.socialLinks || [],
        links: extractedPackage?.links || source.links || [],
        headings: extractedPackage?.headings || source.headings || [],
        posts: extractedPackage?.posts || source.posts || [],
        articles: extractedPackage?.articles || source.articles || [],
        publicEvidence: extractedPackage?.publicEvidence || source.publicEvidence || [],
        author: extractedPackage?.author || source.author || null,
        publishedAt: extractedPackage?.publishedAt || source.publishedAt || null,
        contentLength:
            extractedPackage?.contentLength ||
            source.contentLength ||
            extractedPackage?.visibleText?.length ||
            source.visibleText?.length ||
            0,
        sourceCount: sources.length,
        originalSourceCount: rawPackage?.originalSourceCount ?? sources.length,
        externalWebSourceCount: rawPackage?.externalWebSourceCount ?? sources.filter(item => item?.sourceRole === "external_public_web" || item?.discoveryOrigin === "public_web_search").length,
        firstPartyWebsiteSourceCount: rawPackage?.firstPartyWebsiteSourceCount ?? null,
        webSearchDiscovery: rawPackage?.webSearchDiscovery || {},
        independentReviewDiscovery: rawPackage?.independentReviewDiscovery || {},
        independentReviewSourceCount: rawPackage?.independentReviewSourceCount ?? sources.filter(item => item?.sourceRole === "independent_customer_review").length,
        independentReviewCountsByPlatform: rawPackage?.independentReviewCountsByPlatform || {},
        websiteDiscovery: rawPackage?.websiteDiscovery || {},
        sources
    };
}
