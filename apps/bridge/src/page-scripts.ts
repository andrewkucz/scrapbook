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

/**
 * Reads text and attributes by selector (ADR 0035 `extract`). A function expression: the
 * bridge calls it with the command's validated selectors as a JSON literal, so the only code
 * that runs is this. Never reads what's typed in a field (`.value`).
 */
export const EXTRACT_SCRIPT = `((args) => {
  const clip = (s) => String(s == null ? "" : s).replace(/\\s+/g, " ").trim().slice(0, 2000);
  let roots = [document.documentElement];
  if (args.container) roots = Array.from(document.querySelectorAll(args.container)).slice(0, args.limit || 100);
  return roots.map((root) => {
    const out = {};
    for (const f of args.fields) {
      const el = f.css ? root.querySelector(f.css) : root;
      if (!el) { out[f.name] = null; continue; }
      if (f.attribute) {
        const raw = el.getAttribute(f.attribute);
        if (raw == null) { out[f.name] = null; continue; }
        out[f.name] = /^(href|src|action|poster)$/i.test(f.attribute)
          ? (() => { try { return new URL(raw, location.href).href; } catch (e) { return raw; } })()
          : clip(raw);
      } else {
        out[f.name] = clip(el.innerText || el.textContent || "");
      }
    }
    return out;
  });
})`;

/**
 * Installed in pages while a task is recorded: reports the person's clicks, fills, choices and
 * Enter presses to the bridge as targets (a selector, role, accessible name, label). Values of
 * password and one-time-code fields are never reported.
 */
export const RECORD_SCRIPT = `(() => {
  if (window.__scrapbookRecording) return;
  window.__scrapbookRecording = true;
  const send = (p) => { try { window.__scrapbookRecord && window.__scrapbookRecord(p); } catch (e) {} };
  const clip = (s, n) => String(s == null ? "" : s).replace(/\\s+/g, " ").trim().slice(0, n || 120);
  const unique = (sel) => { try { return document.querySelectorAll(sel).length === 1; } catch (e) { return false; } };
  const quote = (v) => '"' + v.replace(/\\\\/g, "\\\\\\\\").replace(/"/g, '\\\\"') + '"';
  const selectorFor = (el) => {
    const tag = el.tagName.toLowerCase();
    if (el.id && unique("#" + CSS.escape(el.id))) return "#" + CSS.escape(el.id);
    for (const a of ["name", "data-testid", "data-test", "aria-label", "type", "href"]) {
      const v = el.getAttribute(a);
      if (v && v.length < 100) { const s = tag + "[" + a + "=" + quote(v) + "]"; if (unique(s)) return s; }
    }
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      if (node !== el && node.id && unique("#" + CSS.escape(node.id))) { parts.unshift("#" + CSS.escape(node.id)); break; }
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
  const labelOf = (el) => {
    if (el.labels && el.labels.length) return clip(el.labels[0].innerText);
    const by = el.getAttribute("aria-labelledby");
    if (by) { const n = document.getElementById(by.split(/\\s+/)[0]); if (n) return clip(n.innerText); }
    return null;
  };
  const roleOf = (el) => {
    const r = el.getAttribute("role");
    if (r) return r;
    const tag = el.tagName.toLowerCase();
    if (tag === "a" && el.hasAttribute("href")) return "link";
    if (tag === "button" || (tag === "input" && /^(submit|button|reset)$/i.test(el.type))) return "button";
    if (tag === "select") return "combobox";
    if (tag === "input" && /^(checkbox|radio)$/i.test(el.type)) return el.type.toLowerCase();
    if (tag === "input" || tag === "textarea") return "textbox";
    return null;
  };
  const describe = (el) => ({
    css: selectorFor(el),
    role: roleOf(el),
    name: clip(
      el.getAttribute("aria-label") ||
      (el.tagName === "INPUT" && /^(submit|button)$/i.test(el.type) ? el.getAttribute("value") : "") ||
      (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" ? "" : el.innerText) ||
      el.getAttribute("title") || ""
    ) || null,
    label: labelOf(el),
    text: clip(el.innerText, 60) || null,
  });
  const secret = (el) => {
    const t = (el.type || "").toLowerCase();
    const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
    return t === "password" || t === "hidden" || /password|one-time-code|cc-/.test(ac) || /pass|otp|code|cvc|cvv/i.test(el.name || "");
  };
  document.addEventListener("click", (e) => {
    const el = e.target && e.target.closest && e.target.closest("a,button,input,select,textarea,label,summary,[role],[onclick],[tabindex]");
    if (!el) return;
    send({ kind: "click", target: describe(el) });
  }, true);
  document.addEventListener("change", (e) => {
    const el = e.target;
    if (!el || !el.tagName) return;
    const tag = el.tagName.toLowerCase();
    if (tag === "select") {
      const opt = el.options[el.selectedIndex];
      send({ kind: "select", target: describe(el), value: opt ? clip(opt.label || opt.text, 200) : null });
    } else if (tag === "input" || tag === "textarea") {
      if (/^(checkbox|radio|submit|button|file)$/i.test(el.type || "")) return;
      send({ kind: "fill", target: describe(el), value: secret(el) ? "••••" : clip(el.value, 200) });
    }
  }, true);
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !e.target || !e.target.tagName) return;
    send({ kind: "press", key: "Enter", target: describe(e.target) });
  }, true);
})()`;
