/**
 * Cloudflare Worker - Inline CMS Backend (KV storage)
 *
 * Secrets (wrangler secret put):
 *   ADMIN_PASSWORD  - password for edit mode
 *
 * Bindings:
 *   CONTENT_KV      - KV namespace for page content + rate limits
 *
 * Optional vars (wrangler.toml [vars]):
 *   ALLOWED_ORIGINS - comma-separated origins, e.g. https://mysite.com,https://www.mysite.com
 *
 * Routes:
 *   POST /cms/auth     - verify password, return session token
 *   GET  /cms/verify   - check token (X-CMS-Token header)
 *   GET  /cms/content  - read saved content for a page
 *   POST /cms/content  - save content (requires token)
 */

const ALLOWED_TAGS = new Set([
  "b", "strong", "i", "em", "u", "a", "br", "ul", "ol", "li", "p", "span",
]);

const MAX_PAGE_KEY_LEN = 100;
const MAX_PAYLOAD_BYTES = 512_000;
const AUTH_RATE_LIMIT = 10; // attempts per IP per hour

function getCorsHeaders(request, env) {
  const origin = request.headers.get("Origin");
  const allowed = (env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (!allowed.length) {
    return {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-CMS-Token",
    };
  }

  if (origin && allowed.includes(origin)) {
    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-CMS-Token",
      Vary: "Origin",
    };
  }

  return {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-CMS-Token",
  };
}

function json(data, status, cors) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

function safeEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function isValidPageKey(page) {
  return typeof page === "string" && page.length > 0 && page.length <= MAX_PAGE_KEY_LEN && /^[a-zA-Z0-9_-]+$/.test(page);
}

async function generateToken(password, date = new Date()) {
  const day = date.toISOString().slice(0, 10);
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(password), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(day));
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}

async function verifyToken(token, password) {
  const today = await generateToken(password);
  if (safeEqual(token, today)) return true;
  const yesterday = new Date();
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const prev = await generateToken(password, yesterday);
  return safeEqual(token, prev);
}

async function checkAuthRateLimit(env, ip) {
  const key = `ratelimit:auth:${ip}`;
  const raw = await env.CONTENT_KV.get(key);
  const count = raw ? parseInt(raw, 10) : 0;
  if (count >= AUTH_RATE_LIMIT) return false;
  await env.CONTENT_KV.put(key, String(count + 1), { expirationTtl: 3600 });
  return true;
}

/** Strip dangerous markup; keep a small allowlist of inline tags. */
function sanitizeHtml(html) {
  if (typeof html !== "string") return "";
  let out = html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, "")
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, "")
    .replace(/<object\b[^>]*>[\s\S]*?<\/object>/gi, "")
    .replace(/<embed\b[^>]*\/?>/gi, "")
    .replace(/\s+on\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s+formaction\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");

  out = out.replace(/<\/?([a-z][a-z0-9]*)\b[^>]*>/gi, (match, tag) => {
    const t = tag.toLowerCase();
    if (!ALLOWED_TAGS.has(t)) return "";
    if (t === "a") {
      const hrefMatch = match.match(/\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const href = hrefMatch ? (hrefMatch[2] || hrefMatch[3] || hrefMatch[4] || "") : "";
      if (/^\s*javascript:/i.test(href) || /^\s*data:/i.test(href)) return "";
      const safeHref = href.replace(/"/g, "&quot;");
      return `<a href="${safeHref}">`;
    }
    if (match.startsWith("</")) return `</${t}>`;
    return `<${t}>`;
  });

  return out;
}

function sanitizeContent(content) {
  if (!content || typeof content !== "object" || Array.isArray(content)) return null;
  const clean = {};
  for (const [key, value] of Object.entries(content)) {
    if (!/^[a-zA-Z0-9_-]+$/.test(key)) continue;
    clean[key] = sanitizeHtml(String(value));
  }
  return clean;
}

function clientIp(request) {
  return request.headers.get("CF-Connecting-IP") || "unknown";
}

export default {
  async fetch(request, env) {
    const cors = getCorsHeaders(request, env);
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: cors });
    }

    // --- POST /cms/auth ---
    if (url.pathname === "/cms/auth" && request.method === "POST") {
      const ip = clientIp(request);
      if (!(await checkAuthRateLimit(env, ip))) {
        return json({ error: "Too many attempts. Try again later." }, 429, cors);
      }

      const { password } = await request.json().catch(() => ({}));
      if (!password || !env.ADMIN_PASSWORD || !safeEqual(password, env.ADMIN_PASSWORD)) {
        return json({ error: "Invalid password" }, 401, cors);
      }

      const token = await generateToken(env.ADMIN_PASSWORD);
      return json({ token }, 200, cors);
    }

    // --- GET /cms/verify ---
    if (url.pathname === "/cms/verify" && request.method === "GET") {
      const token = request.headers.get("X-CMS-Token");
      if (!token || !env.ADMIN_PASSWORD || !(await verifyToken(token, env.ADMIN_PASSWORD))) {
        return json({ error: "Unauthorized" }, 401, cors);
      }
      return json({ ok: true }, 200, cors);
    }

    // --- GET /cms/content?page=... ---
    if (url.pathname === "/cms/content" && request.method === "GET") {
      const page = url.searchParams.get("page") || "home";
      if (!isValidPageKey(page)) {
        return json({ error: "Invalid page key" }, 400, cors);
      }
      const content = await env.CONTENT_KV.get(`page:${page}`, "json");
      return json({ content: content || {} }, 200, {
        ...cors,
        "Cache-Control": "no-store",
      });
    }

    // --- POST /cms/content ---
    if (url.pathname === "/cms/content" && request.method === "POST") {
      const token = request.headers.get("X-CMS-Token");
      if (!token || !env.ADMIN_PASSWORD || !(await verifyToken(token, env.ADMIN_PASSWORD))) {
        return json({ error: "Unauthorized" }, 401, cors);
      }

      const body = await request.json().catch(() => ({}));
      const { page, content } = body;

      if (!isValidPageKey(page)) {
        return json({ error: "Invalid page key" }, 400, cors);
      }

      const clean = sanitizeContent(content);
      if (!clean || !Object.keys(clean).length) {
        return json({ error: "Missing or invalid content" }, 400, cors);
      }

      const payload = JSON.stringify(clean);
      if (payload.length > MAX_PAYLOAD_BYTES) {
        return json({ error: "Content too large" }, 413, cors);
      }

      await env.CONTENT_KV.put(`page:${page}`, payload);
      return json({ ok: true }, 200, cors);
    }

    return json({ error: "Not found" }, 404, cors);
  },
};
