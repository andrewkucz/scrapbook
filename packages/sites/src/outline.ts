/**
 * A compact, value-free text outline of a page snapshot: what the AI proposer sees (ADR 0033).
 * It lists structure (forms, fields, buttons, sign-in links, headings, messages) and never input
 * values, cookies, query values or page body text.
 */
import type { PageSnapshot, SnapInput } from "./snapshot";

const clip = (s: string | null | undefined, max = 80) => {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};

/** Drops query values and fragments: they can carry tokens or personal data. */
export function stripUrl(url: string): string {
  try {
    const u = new URL(url);
    const keys = [...new Set(u.searchParams.keys())];
    return `${u.origin}${u.pathname}${keys.length ? `?${keys.map((k) => `${k}=…`).join("&")}` : ""}`;
  } catch {
    return clip(url, 200);
  }
}

function describeInput(i: SnapInput): string {
  const bits = [
    `${i.tag}${i.tag === "input" ? `[type=${i.type || "text"}]` : ""}`,
    i.name ? `name="${clip(i.name, 40)}"` : null,
    i.id ? `id="${clip(i.id, 40)}"` : null,
    i.autocomplete ? `autocomplete="${clip(i.autocomplete, 40)}"` : null,
    i.label ? `label="${clip(i.label)}"` : null,
    i.placeholder ? `placeholder="${clip(i.placeholder)}"` : null,
    i.required ? "required" : null,
    i.visible ? null : "hidden",
  ];
  return `${bits.filter(Boolean).join(" ")} → css: ${clip(i.selector, 160)}`;
}

const SIGN_IN_LINK = /log|sign|account|auth|member|session/i;

/** The outline, about 2–6 KB for a typical sign-in page. */
export function outlineSnapshot(s: PageSnapshot, opts: { maxItems?: number } = {}): string {
  const max = opts.maxItems ?? 40;
  const lines = [`URL: ${stripUrl(s.url)}`, `Title: ${clip(s.title, 120)}`];
  if (s.headings.length)
    lines.push(
      `Headings: ${s.headings
        .slice(0, 8)
        .map((h) => clip(h))
        .join(" | ")}`,
    );
  if (s.alerts.length)
    lines.push(
      `Messages: ${s.alerts
        .slice(0, 6)
        .map((a) => clip(a, 160))
        .join(" | ")}`,
    );
  if (s.captcha.length) lines.push(`CAPTCHA: ${s.captcha.join(", ")}`);
  if (s.frames.length) lines.push(`Frames: ${s.frames.slice(0, 8).join(", ")}`);
  s.forms.forEach((f, idx) => {
    lines.push(
      `Form ${idx} (${f.method.toUpperCase()} ${f.action ? stripUrl(f.action) : "same page"}) → css: ${clip(f.selector, 160)}`,
    );
    for (const i of s.inputs.filter((x) => x.form === idx).slice(0, max))
      lines.push(`  - ${describeInput(i)}`);
    for (const b of s.buttons.filter((x) => x.form === idx).slice(0, 10)) {
      lines.push(
        `  - button "${clip(b.text, 60)}"${b.type ? ` [type=${b.type}]` : ""}${b.visible ? "" : " hidden"} → css: ${clip(b.selector, 160)}`,
      );
    }
  });
  const loose = s.inputs.filter((i) => i.form === null && i.visible).slice(0, max);
  if (loose.length) {
    lines.push("Fields outside forms:");
    for (const i of loose) lines.push(`  - ${describeInput(i)}`);
  }
  const looseButtons = s.buttons.filter((b) => b.form === null && b.visible).slice(0, 20);
  if (looseButtons.length) {
    lines.push("Buttons outside forms:");
    for (const b of looseButtons)
      lines.push(`  - "${clip(b.text, 60)}" → css: ${clip(b.selector, 160)}`);
  }
  const links = s.links
    .filter((l) => l.visible && (SIGN_IN_LINK.test(l.text) || SIGN_IN_LINK.test(l.href)))
    .slice(0, 15);
  if (links.length) {
    lines.push("Account links:");
    for (const l of links)
      lines.push(`  - "${clip(l.text, 60)}" ${stripUrl(l.href)} → css: ${clip(l.selector, 160)}`);
  }
  return lines.join("\n");
}
