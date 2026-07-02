# CF-Mini-CMS

A tiny inline editor for static sites. Your client clicks a discreet link in the footer, enters a password, edits text right on the page, and hits save. Changes land in Cloudflare KV instantly — no redeploy, no WordPress, no sanity loss.

You keep building sites the normal way (HTML on Pages). The CMS just overlays saved copy on top at runtime.

---

## What's in the box

```
cms-editor/
├── public/
│   ├── index.html        ← example site (Belize facts, in our case)
│   └── cms-editor.js     ← drop this script on every page you want editable
└── worker/
    ├── index.js          ← handles login + reading/writing KV
    └── wrangler.toml     ← worker config
```

---

## How it actually works

You write HTML like you always do. Tag anything editable with `data-cms-id`, deploy to Pages, done.

When someone visits the site, `cms-editor.js` quietly asks the Worker: *"hey, any saved overrides for this page?"* If KV has content, it swaps it in. If not, they see your default HTML.

```
Your HTML on Pages          KV storage              What visitors see
──────────────────          ──────────              ─────────────────
<h1 data-cms-id="hero">      page:home → {           Page loads, fetches KV,
  Welcome!                     "hero": "Hello!!"       replaces the heading
</h1>                        }
```

A few things worth knowing:

- **HTML** is the layout and the fallback text
- **KV keys** look like `page:home` or `page:about` (based on the URL path)
- **KV values** are just JSON: `{ "hero_heading": "some html", ... }`
- **Saving** is immediate — no git commit, no waiting for a build

---

## Getting it live

### 1. Install Wrangler and log in

```bash
npm install -g wrangler
wrangler login
```

### 2. Create a KV namespace

```bash
cd worker
wrangler kv:namespace create CONTENT_KV
```

Copy the `id` from the output and paste it into `wrangler.toml`.

### 3. Set the admin password

```bash
wrangler secret put ADMIN_PASSWORD
```
(You can handle bindings in the CF dashboard too, all the same.)

Pick something your client can remember but strangers can't guess.

While you're at it, you can lock down CORS in `wrangler.toml` so only your domain can talk to the Worker:

```toml
[vars]
ALLOWED_ORIGINS = "https://yoursite.pages.dev,https://www.yoursite.com"
```

### 4. Deploy the Worker

```bash
wrangler deploy
```

Grab the URL it gives you (something like `https://cms-editor-worker.you.workers.dev`).

### 5. Deploy the site to Cloudflare Pages

Upload the `public/` folder, or connect a GitHub repo with `/public` as the output directory.

### 6. Add the script to your pages

```html
<script
  src="/cms-editor.js"
  data-worker="https://cms-editor-worker.YOUR-SUBDOMAIN.workers.dev"
></script>
```

**Testing locally without a Worker?** This only works on localhost:

```html
<script src="/cms-editor.js" data-dev="true"></script>
```

---

## Making content editable

Put a unique `data-cms-id` on any element:

```html
<h1 data-cms-id="hero_heading">Welcome to our site</h1>
<p data-cms-id="hero_subtext">We do great things.</p>
```

Ids should be unique per page. Stick to `snake_case` and you'll be fine.

Add a footer link so admins can get in:

```html
<a href="#" data-cms-trigger>Edit site</a>
```

If you forget, the script will try to add one to your `<footer>` automatically.

---

## What editors get

- A low-key **footer link** that opens a password prompt
- A **bubble toolbar** when they highlight text (bold, italic, underline, links)
- Plain-text paste (so Word doesn't wreck your markup)
- Sanitized HTML on save and load
- Sessions that last through the day (with a little grace period around midnight UTC)

The save bar at the bottom handles saving and exiting edit mode.

---

## Worker API (if you're curious)

| Route | Method | Needs login? | What it does |
|-------|--------|--------------|--------------|
| `/cms/auth` | POST | — | Check password, hand back a token |
| `/cms/verify` | GET | Token | "Am I still logged in?" |
| `/cms/content?page=` | GET | — | Read saved content for a page |
| `/cms/content` | POST | Token | Write saved content to KV |

---

## Security (the short version)

The password lives in a Worker secret — never in your HTML or JS. Auth is rate-limited to 10 tries per IP per hour. Tokens sit in `sessionStorage` and disappear when the tab closes.

For production, set `ALLOWED_ORIGINS` so random sites can't call your Worker from the browser. If you need something beefier, Cloudflare Access works nicely in front of the `/cms/*` routes.

---

## Ideas for later

**Different password per client?** Deploy a separate Worker (with its own KV namespace) for each one.

**Images?** KV isn't the place — add an R2 upload route on the Worker and store URLs in the HTML.

**Want a paper trail?** Append to a `log:{page}` key in KV every time someone saves.

**Don't want a separate Worker subdomain?** Move the API routes to Pages Functions on the same domain as the site.
