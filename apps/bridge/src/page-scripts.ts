/**
 * Scripts the bridge runs inside pages. They are plain JavaScript strings, not functions: a
 * bundler's helpers (`__name`…) would break a serialized function, and a string makes it plain
 * that nothing from the hub is ever evaluated. Only these fixed scripts run in pages.
 *
 * The snapshot describes structure only. It never reads what is typed in a field (`.value`):
 * fields are described by type, name, label and placeholder.
 */

/** Returns a `PageSnapshot` (`@scrapbook/sites/snapshot`) of the top frame. URLs are raw here. */
export const SNAPSHOT_SCRIPT = `(() => {
  const clip = (s, n) => {
    const t = String(s == null ? "" : s).replace(/\\s+/g, " ").trim();
    const max = n || 120;
    return t.length > max ? t.slice(0, max) + "…" : t;
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const st = getComputedStyle(el);
    return st.visibility !== "hidden" && st.display !== "none" && Number(st.opacity) > 0.05;
  };
  const unique = (sel) => {
    try { return document.querySelectorAll(sel).length === 1; } catch (e) { return false; }
  };
  const quote = (v) => '"' + v.replace(/\\\\/g, "\\\\\\\\").replace(/"/g, '\\\\"') + '"';
  const selectorFor = (el) => {
    const tag = el.tagName.toLowerCase();
    if (el.id && unique("#" + CSS.escape(el.id))) return "#" + CSS.escape(el.id);
    for (const a of ["name", "autocomplete", "type", "data-testid", "data-test", "aria-label"]) {
      const v = el.getAttribute(a);
      if (v && v.length < 100) {
        const s = tag + "[" + a + "=" + quote(v) + "]";
        if (unique(s)) return s;
      }
    }
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      if (node !== el && node.id && unique("#" + CSS.escape(node.id))) {
        parts.unshift("#" + CSS.escape(node.id));
        break;
      }
      let part = node.tagName.toLowerCase();
      const parent = node.parentElement;
      if (parent) {
        const same = Array.from(parent.children).filter((c) => c.tagName === node.tagName);
        if (same.length > 1) part += ":nth-of-type(" + (same.indexOf(node) + 1) + ")";
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(" > ");
  };
  const textById = (ids) =>
    ids.split(/\\s+/).map((id) => {
      const n = document.getElementById(id);
      return n ? n.innerText || n.textContent || "" : "";
    }).join(" ");
  const labelOf = (el) => {
    const aria = el.getAttribute("aria-label");
    if (aria) return clip(aria);
    const by = el.getAttribute("aria-labelledby");
    if (by) {
      const t = textById(by);
      if (t.trim()) return clip(t);
    }
    if (el.labels && el.labels.length) {
      const t = el.labels[0].innerText || el.labels[0].textContent || "";
      if (t.trim()) return clip(t);
    }
    return null;
  };
  const forms = Array.from(document.forms);
  const formIndex = (el) => {
    const f = el.form || el.closest("form");
    const i = f ? forms.indexOf(f) : -1;
    return i >= 0 ? i : null;
  };
  const absolute = (href) => {
    try { return new URL(href, location.href).href; } catch (e) { return null; }
  };

  const inputs = [];
  for (const el of document.querySelectorAll("input, select, textarea")) {
    const tag = el.tagName.toLowerCase();
    const type = tag === "input" ? (el.getAttribute("type") || "text").toLowerCase() : tag === "select" ? "select" : "textarea";
    if (["hidden", "submit", "button", "image", "reset"].includes(type)) continue;
    inputs.push({
      selector: selectorFor(el),
      tag,
      type,
      name: el.getAttribute("name"),
      id: el.id || null,
      autocomplete: el.getAttribute("autocomplete"),
      label: labelOf(el),
      placeholder: el.getAttribute("placeholder"),
      required: el.required === true || el.getAttribute("aria-required") === "true",
      visible: visible(el),
      form: formIndex(el),
    });
    if (inputs.length >= 60) break;
  }

  const buttons = [];
  for (const el of document.querySelectorAll('button, input[type=submit], input[type=button], input[type=image], [role=button]')) {
    const isInput = el.tagName === "INPUT";
    const text = isInput
      ? el.getAttribute("value") || el.getAttribute("alt") || el.getAttribute("aria-label") || ""
      : el.innerText || el.getAttribute("aria-label") || el.getAttribute("title") || "";
    buttons.push({
      selector: selectorFor(el),
      text: clip(text, 80),
      type: el.getAttribute("type"),
      visible: visible(el),
      form: formIndex(el),
    });
    if (buttons.length >= 60) break;
  }

  const links = [];
  for (const el of document.querySelectorAll("a[href]")) {
    const href = absolute(el.getAttribute("href"));
    if (!href || !/^https?:/.test(href)) continue;
    const text = el.innerText || el.getAttribute("aria-label") || el.getAttribute("title") || "";
    if (!text.trim()) continue;
    links.push({ selector: selectorFor(el), text: clip(text, 80), href, visible: visible(el) });
  }
  links.sort((a, b) => Number(b.visible) - Number(a.visible));

  const headings = Array.from(document.querySelectorAll("h1, h2, h3"))
    .filter(visible).map((h) => clip(h.innerText, 120)).filter(Boolean).slice(0, 12);

  const alerts = [];
  for (const el of document.querySelectorAll('[role=alert], [role=status], [aria-live=assertive], [aria-live=polite], .error, .errors, .alert, .notice, .flash, [class*="error-message"], [class*="ErrorMessage"]')) {
    if (!visible(el)) continue;
    const t = clip(el.innerText, 200);
    if (t && !alerts.includes(t)) alerts.push(t);
    if (alerts.length >= 10) break;
  }

  const frames = [];
  for (const f of document.querySelectorAll("iframe[src]")) {
    try {
      const h = new URL(f.getAttribute("src"), location.href).hostname;
      if (h && !frames.includes(h)) frames.push(h);
    } catch (e) {}
  }

  const captcha = [];
  const seen = (name) => { if (!captcha.includes(name)) captcha.push(name); };
  for (const f of document.querySelectorAll("iframe[src]")) {
    const src = f.getAttribute("src") || "";
    if (!visible(f) || f.closest(".grecaptcha-badge") || /size=invisible/.test(src)) continue;
    if (/recaptcha/.test(src)) seen("reCAPTCHA");
    else if (/hcaptcha/.test(src)) seen("hCaptcha");
    else if (/challenges\\.cloudflare\\.com/.test(src)) seen("Turnstile");
    else if (/arkoselabs|funcaptcha/.test(src)) seen("Arkose");
    else if (/geetest/.test(src)) seen("GeeTest");
  }
  if (document.querySelector("#challenge-form, #cf-challenge-running, .cf-browser-verification")) seen("Cloudflare check");
  for (const el of document.querySelectorAll('[id*="captcha" i], [class*="captcha" i]')) {
    if (el.closest(".grecaptcha-badge") || !visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width >= 60 && r.height >= 30) { seen("CAPTCHA"); break; }
  }
  if (captcha.length > 1) {
    const i = captcha.indexOf("CAPTCHA");
    if (i >= 0) captcha.splice(i, 1);
  }

  return {
    url: location.href,
    title: clip(document.title, 200),
    forms: forms.slice(0, 20).map((f) => ({
      selector: selectorFor(f),
      action: f.getAttribute("action") ? absolute(f.getAttribute("action")) : null,
      method: (f.getAttribute("method") || "get").toLowerCase(),
    })),
    inputs,
    buttons,
    links: links.slice(0, 80),
    headings,
    alerts,
    frames: frames.slice(0, 20),
    captcha,
  };
})()`;

/** The page's visible text, for a check's `pattern`. */
export const TEXT_SCRIPT = `(() => (document.body ? document.body.innerText : "").slice(0, 500000))()`;

/** The browser's user agent. */
export const USER_AGENT_SCRIPT = `navigator.userAgent`;
