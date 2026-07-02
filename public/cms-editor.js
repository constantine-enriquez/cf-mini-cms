/**
 * cms-editor.js — Inline CMS editor (KV-backed via Cloudflare Worker)
 *
 * Usage:
 *   <script src="/cms-editor.js" data-worker="https://your-worker.workers.dev"></script>
 *
 * Optional attributes:
 *   data-dev="true"  — enable demo mode without a worker (localhost only by default)
 *
 * Mark editable fields with data-cms-id="unique_key" (recommended).
 * Add <a href="#" data-cms-trigger>Edit site</a> in the footer to open the editor.
 */

(function () {
  const script = document.currentScript;
  const WORKER_URL = (script && script.dataset.worker) || "";
  const DEV_MODE = (script && script.dataset.dev === "true") || isLocalhost();
  const PAGE_KEY = window.location.pathname.replace(/\//g, "_").replace(/^_/, "") || "home";
  const TOKEN_KEY = "cms_token";

  const ALLOWED_TAGS = /^(b|strong|i|em|u|a|br|ul|ol|li|p|span)$/i;

  function isLocalhost() {
    const h = window.location.hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
  }

  function isDemoMode() {
    return !WORKER_URL && DEV_MODE;
  }

  /* ───────────── HTML sanitization ───────────── */
  function sanitizeHtml(html) {
    if (typeof html !== "string") return "";
    let out = html
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
      .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, "")
      .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, "")
      .replace(/\s+on\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");

    out = out.replace(/<\/?([a-z][a-z0-9]*)\b[^>]*>/gi, (match, tag) => {
      if (!ALLOWED_TAGS.test(tag)) return "";
      if (tag.toLowerCase() === "a") {
        const hrefMatch = match.match(/\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i);
        const href = hrefMatch ? (hrefMatch[2] || hrefMatch[3] || hrefMatch[4] || "") : "";
        if (/^\s*javascript:/i.test(href) || /^\s*data:/i.test(href)) return "";
        return `<a href="${href.replace(/"/g, "&quot;")}">`;
      }
      return match.startsWith("</") ? `</${tag.toLowerCase()}>` : `<${tag.toLowerCase()}>`;
    });
    return out;
  }

  /* ───────────── Styles ───────────── */
  const style = document.createElement("style");
  style.textContent = `
    html.cms-pending [data-cms-id],
    html.cms-pending [data-cms]:not([data-cms=""]) {
      visibility: hidden;
    }

    [data-cms-trigger] {
      display: inline-block;
      margin-top: 10px;
      font-size: 0.75rem;
      font-weight: 600;
      color: inherit;
      opacity: 0.4;
      text-decoration: none;
      cursor: pointer;
      transition: opacity 0.15s;
    }
    [data-cms-trigger]:hover { opacity: 0.7; }
    [data-cms-trigger].cms-active { opacity: 0.85; }

    #cms-overlay {
      display: none; position: fixed; inset: 0; z-index: 99999;
      background: rgba(0,0,0,.55); backdrop-filter: blur(4px);
      align-items: center; justify-content: center;
    }
    #cms-overlay.open { display: flex; }
    #cms-modal {
      background: #fff; border-radius: 16px; padding: 36px 32px 28px;
      width: min(400px, 90vw); box-shadow: 0 24px 64px rgba(0,0,0,.25);
      font-family: system-ui, sans-serif;
    }
    #cms-modal h2 { margin: 0 0 6px; font-size: 20px; font-weight: 700; color: #09090b; }
    #cms-modal p { margin: 0 0 20px; font-size: 14px; color: #71717a; }
    #cms-modal input[type=password] {
      width: 100%; box-sizing: border-box; padding: 11px 14px; border-radius: 8px;
      border: 1.5px solid #e4e4e7; font-size: 15px; outline: none;
      transition: border-color .15s; margin-bottom: 12px;
    }
    #cms-modal input[type=password]:focus { border-color: #18181b; }
    #cms-modal input.error { border-color: #ef4444; }
    #cms-modal .cms-error-msg { font-size: 13px; color: #ef4444; margin: -6px 0 10px; display: none; }
    #cms-modal .cms-error-msg.show { display: block; }
    #cms-modal .cms-btn-row { display: flex; gap: 8px; justify-content: flex-end; margin-top: 4px; }
    #cms-modal button {
      padding: 9px 20px; border-radius: 8px; font-size: 14px;
      font-weight: 600; cursor: pointer; border: none;
    }
    #cms-cancel-btn { background: #f4f4f5; color: #3f3f46; }
    #cms-cancel-btn:hover { background: #e4e4e7; }
    #cms-login-btn { background: #18181b; color: #fff; }
    #cms-login-btn:hover { background: #27272a; }
    #cms-login-btn:disabled { opacity: .5; cursor: not-allowed; }

    #cms-toolbar {
      display: none; position: fixed; bottom: 24px; left: 50%;
      transform: translateX(-50%); background: #18181b; color: #fff;
      border-radius: 12px; padding: 10px 16px; gap: 10px;
      align-items: center; font-family: system-ui, sans-serif;
      font-size: 13px; box-shadow: 0 8px 32px rgba(0,0,0,.4);
      z-index: 99997; white-space: nowrap;
    }
    #cms-toolbar.visible { display: flex; }
    #cms-toolbar .cms-status { color: #a1a1aa; }
    #cms-toolbar .cms-divider { width: 1px; height: 18px; background: #3f3f46; }
    #cms-save-btn, #cms-exit-btn {
      padding: 6px 14px; border-radius: 7px; font-size: 13px;
      font-weight: 600; cursor: pointer; border: none;
    }
    #cms-save-btn { background: #22c55e; color: #052e16; }
    #cms-save-btn:hover { background: #16a34a; }
    #cms-save-btn:disabled { opacity: .5; cursor: not-allowed; }
    #cms-exit-btn { background: #3f3f46; color: #d4d4d8; }
    #cms-exit-btn:hover { background: #52525b; }

    #cms-bubble {
      display: none; position: absolute; z-index: 99996;
      background: #18181b; border-radius: 8px; padding: 4px 6px; gap: 2px;
      box-shadow: 0 4px 16px rgba(0,0,0,.35); align-items: center;
    }
    #cms-bubble.visible { display: flex; }
    #cms-bubble button {
      background: transparent; border: none; color: #e4e4e7;
      font: 600 13px/1 system-ui, sans-serif; padding: 6px 10px;
      border-radius: 5px; cursor: pointer; min-width: 32px;
    }
    #cms-bubble button:hover { background: #3f3f46; color: #fff; }
    #cms-bubble .cms-bubble-sep { width: 1px; height: 16px; background: #3f3f46; margin: 0 2px; }

    [data-cms-editable]:hover {
      outline: 2px dashed #3b82f6 !important; outline-offset: 3px; cursor: text;
    }
    [data-cms-editable]:focus {
      outline: 2px solid #3b82f6 !important; outline-offset: 3px;
    }
  `;
  document.head.appendChild(style);

  /* ───────────── DOM ───────────── */
  const overlay = document.createElement("div");
  overlay.id = "cms-overlay";
  overlay.innerHTML = `
    <div id="cms-modal">
      <h2>✏️ Editor Login</h2>
      <p>Enter your admin password to enable editing.</p>
      <input type="password" id="cms-pw-input" placeholder="Password" autocomplete="current-password" />
      <div class="cms-error-msg" id="cms-error-msg">Incorrect password. Please try again.</div>
      <div class="cms-btn-row">
        <button id="cms-cancel-btn">Cancel</button>
        <button id="cms-login-btn">Unlock Editor</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  /* Footer edit trigger — use [data-cms-trigger] in HTML, or auto-add to <footer> */
  let editTrigger = document.querySelector("[data-cms-trigger]");
  if (!editTrigger) {
    const footer = document.querySelector("footer");
    if (footer) {
      editTrigger = document.createElement("a");
      editTrigger.href = "#";
      editTrigger.setAttribute("data-cms-trigger", "");
      footer.appendChild(editTrigger);
    }
  }

  function updateTriggerState() {
    if (!editTrigger) return;
    editTrigger.textContent = editMode ? "Exit editor" : "Edit site";
    editTrigger.classList.toggle("cms-active", editMode);
  }

  const toolbar = document.createElement("div");
  toolbar.id = "cms-toolbar";
  toolbar.innerHTML = `
    <span class="cms-status" id="cms-status-msg">Select text to format</span>
    <div class="cms-divider"></div>
    <button id="cms-save-btn">💾 Save Changes</button>
    <button id="cms-exit-btn">Exit</button>
  `;
  document.body.appendChild(toolbar);

  const bubble = document.createElement("div");
  bubble.id = "cms-bubble";
  bubble.innerHTML = `
    <button type="button" data-cmd="bold" title="Bold"><b>B</b></button>
    <button type="button" data-cmd="italic" title="Italic"><i>I</i></button>
    <button type="button" data-cmd="underline" title="Underline"><u>U</u></button>
    <span class="cms-bubble-sep"></span>
    <button type="button" data-cmd="link" title="Link">🔗</button>
    <button type="button" data-cmd="unlink" title="Remove link">✕</button>
  `;
  document.body.appendChild(bubble);

  /* ───────────── State ───────────── */
  let editMode = false;
  let hasChanges = false;
  const originalContent = {};

  /* ───────────── Helpers ───────────── */
  function getEditableElements() {
    const explicit = [...document.querySelectorAll("[data-cms-id], [data-cms]")];
    if (explicit.length) return explicit;
    return [...document.querySelectorAll("h1,h2,h3,h4,h5,h6,p,li,blockquote,td,th,label,span")];
  }

  function getKey(el, idx) {
    if (el.dataset.cmsId) return el.dataset.cmsId;
    const cms = el.dataset.cms;
    if (cms && cms !== "true") return cms;
    return `${el.tagName.toLowerCase()}_${idx}`;
  }

  function saveOriginal(el, idx) {
    const k = getKey(el, idx);
    originalContent[k] = el.innerHTML;
    el.setAttribute("data-cms-key", k);
  }

  function onPaste(e) {
    e.preventDefault();
    const text = e.clipboardData.getData("text/plain");
    document.execCommand("insertText", false, text);
    onEdit();
  }

  /* ───────────── Bubble toolbar ───────────── */
  function hideBubble() {
    bubble.classList.remove("visible");
  }

  function positionBubble() {
    if (!editMode) return hideBubble();
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return hideBubble();

    const node = sel.anchorNode;
    const el = node && (node.nodeType === 3 ? node.parentElement : node);
    if (!el || !el.closest("[data-cms-editable]")) return hideBubble();

    const rect = sel.getRangeAt(0).getBoundingClientRect();
    if (!rect.width && !rect.height) return hideBubble();

    bubble.style.top = `${rect.top + window.scrollY - bubble.offsetHeight - 8}px`;
    bubble.style.left = `${Math.max(8, rect.left + window.scrollX - bubble.offsetWidth / 2 + rect.width / 2)}px`;
    bubble.classList.add("visible");
  }

  bubble.addEventListener("mousedown", (e) => e.preventDefault());

  bubble.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-cmd]");
    if (!btn) return;
    const cmd = btn.dataset.cmd;
    if (cmd === "link") {
      const url = prompt("Enter URL:", "https://");
      if (url) document.execCommand("createLink", false, url);
    } else if (cmd === "unlink") {
      document.execCommand("unlink", false, null);
    } else {
      document.execCommand(cmd, false, null);
    }
    onEdit();
    positionBubble();
  });

  document.addEventListener("selectionchange", positionBubble);

  /* ───────────── Auth ───────────── */
  function getToken() { return sessionStorage.getItem(TOKEN_KEY); }
  function setToken(t) { sessionStorage.setItem(TOKEN_KEY, t); }

  async function login(password) {
    if (isDemoMode()) {
      console.warn("[CMS] Demo mode — changes are not saved to KV.");
      setToken("demo");
      return true;
    }
    if (!WORKER_URL) {
      console.error("[CMS] No data-worker URL configured.");
      return false;
    }
    try {
      const res = await fetch(`${WORKER_URL}/cms/auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (res.ok) {
        const { token } = await res.json();
        setToken(token);
        return true;
      }
    } catch (e) {
      console.error("[CMS] Auth error", e);
    }
    return false;
  }

  async function verifySession() {
    if (isDemoMode()) return getToken() === "demo";
    if (!WORKER_URL || !getToken()) return false;
    try {
      const res = await fetch(`${WORKER_URL}/cms/verify`, {
        headers: { "X-CMS-Token": getToken() },
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /* ───────────── Load saved content from KV ───────────── */
  async function loadContent() {
    if (!WORKER_URL) {
      document.documentElement.classList.remove("cms-pending");
      return;
    }
    document.documentElement.classList.add("cms-pending");
    try {
      const res = await fetch(`${WORKER_URL}/cms/content?page=${encodeURIComponent(PAGE_KEY)}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const { content } = await res.json();
      if (!content) return;
      getEditableElements().forEach((el, idx) => {
        const k = getKey(el, idx);
        if (content[k] !== undefined) {
          el.innerHTML = sanitizeHtml(content[k]);
        }
      });
    } catch (e) {
      console.error("[CMS] Load error", e);
    } finally {
      document.documentElement.classList.remove("cms-pending");
    }
  }

  /* ───────────── Edit mode ───────────── */
  function enterEditMode() {
    editMode = true;
    updateTriggerState();
    toolbar.classList.add("visible");

    getEditableElements().forEach((el, idx) => {
      saveOriginal(el, idx);
      el.setAttribute("data-cms-editable", "");
      el.setAttribute("contenteditable", "true");
      el.addEventListener("input", onEdit);
      el.addEventListener("paste", onPaste);
    });
  }

  function exitEditMode(revert = false) {
    editMode = false;
    hideBubble();
    updateTriggerState();
    toolbar.classList.remove("visible");

    getEditableElements().forEach((el) => {
      el.removeAttribute("data-cms-editable");
      el.removeAttribute("contenteditable");
      el.removeEventListener("input", onEdit);
      el.removeEventListener("paste", onPaste);
      if (revert) {
        const k = el.getAttribute("data-cms-key");
        if (k && originalContent[k] !== undefined) {
          el.innerHTML = originalContent[k];
        }
      }
    });
    hasChanges = false;
    document.getElementById("cms-status-msg").textContent = "Select text to format";
  }

  function onEdit() {
    hasChanges = true;
    document.getElementById("cms-status-msg").textContent = "Unsaved changes";
  }

  function syncOriginalContent(content) {
    getEditableElements().forEach((el) => {
      const k = el.getAttribute("data-cms-key");
      if (!k) return;
      if (content && content[k] !== undefined) {
        el.innerHTML = content[k];
        originalContent[k] = content[k];
      } else {
        originalContent[k] = el.innerHTML;
      }
    });
  }

  /* ───────────── Save to KV ───────────── */
  async function saveContent() {
    const saveBtn = document.getElementById("cms-save-btn");
    saveBtn.disabled = true;
    saveBtn.textContent = "Saving…";

    const content = {};
    getEditableElements().forEach((el) => {
      const k = el.getAttribute("data-cms-key");
      if (k) content[k] = sanitizeHtml(el.innerHTML);
    });

    if (isDemoMode()) {
      console.log("[CMS] Demo save:", content);
      syncOriginalContent(content);
      saveBtn.textContent = "✅ Saved (demo)";
      hasChanges = false;
      document.getElementById("cms-status-msg").textContent = "Demo — not saved to KV";
      setTimeout(() => { saveBtn.textContent = "💾 Save Changes"; saveBtn.disabled = false; }, 1500);
      return;
    }

    try {
      const res = await fetch(`${WORKER_URL}/cms/content`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CMS-Token": getToken(),
        },
        body: JSON.stringify({ page: PAGE_KEY, content }),
      });

      if (res.ok) {
        syncOriginalContent(content);
        saveBtn.textContent = "✅ Saved!";
        hasChanges = false;
        document.getElementById("cms-status-msg").textContent = "All changes saved";
        setTimeout(() => { saveBtn.textContent = "💾 Save Changes"; saveBtn.disabled = false; }, 1500);
      } else if (res.status === 401) {
        alert("Session expired. Please log in again.");
        exitEditMode(false);
        sessionStorage.removeItem(TOKEN_KEY);
        saveBtn.disabled = false;
        saveBtn.textContent = "💾 Save Changes";
      } else {
        throw new Error("Save failed");
      }
    } catch (e) {
      alert("Failed to save. Check your connection and try again.");
      saveBtn.disabled = false;
      saveBtn.textContent = "💾 Save Changes";
    }
  }

  /* ───────────── Events ───────────── */
  async function handleEditToggle(e) {
    if (e) e.preventDefault();
    if (editMode) {
      if (hasChanges && !confirm("Exit without saving?")) return;
      exitEditMode(hasChanges);
    } else if (await verifySession()) {
      enterEditMode();
    } else {
      sessionStorage.removeItem(TOKEN_KEY);
      overlay.classList.add("open");
      setTimeout(() => document.getElementById("cms-pw-input").focus(), 50);
    }
  }

  if (editTrigger) {
    editTrigger.addEventListener("click", handleEditToggle);
    updateTriggerState();
  }

  document.getElementById("cms-cancel-btn").addEventListener("click", () => {
    overlay.classList.remove("open");
    document.getElementById("cms-pw-input").value = "";
    document.getElementById("cms-error-msg").classList.remove("show");
    document.getElementById("cms-pw-input").classList.remove("error");
  });

  document.getElementById("cms-login-btn").addEventListener("click", async () => {
    const pw = document.getElementById("cms-pw-input").value;
    const loginBtn = document.getElementById("cms-login-btn");
    const errorMsg = document.getElementById("cms-error-msg");
    const pwInput = document.getElementById("cms-pw-input");

    if (!pw) return;
    loginBtn.disabled = true;
    loginBtn.textContent = "Checking…";
    errorMsg.classList.remove("show");
    pwInput.classList.remove("error");

    const ok = await login(pw);
    if (ok) {
      overlay.classList.remove("open");
      pwInput.value = "";
      enterEditMode();
    } else {
      errorMsg.classList.add("show");
      pwInput.classList.add("error");
      pwInput.select();
    }
    loginBtn.disabled = false;
    loginBtn.textContent = "Unlock Editor";
  });

  document.getElementById("cms-pw-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") document.getElementById("cms-login-btn").click();
  });

  document.getElementById("cms-save-btn").addEventListener("click", saveContent);
  document.getElementById("cms-exit-btn").addEventListener("click", () => {
    if (hasChanges && !confirm("Exit without saving? Changes will be lost.")) return;
    exitEditMode(hasChanges);
  });

  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) document.getElementById("cms-cancel-btn").click();
  });

  /* ───────────── Init ───────────── */
  if (WORKER_URL) {
    document.documentElement.classList.add("cms-pending");
  }
  loadContent();
})();
