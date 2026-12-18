/**
 * Deterministic sign-in detection (ADR 0033): finds the way in, the sign-in form, and signs of a
 * challenge (CAPTCHA, one-time code) in page snapshots. The AI proposer drafts alongside it
 * (ADR 0034) for pages these heuristics don't understand; detection alone works with AI off.
 */
import { type AuthDefinition, type AuthStep, DEFINITION_VERSION, type Target } from "./definition";
import { hostInDomains, normalizeDomain } from "./domains";
import type { PageSnapshot, SnapButton, SnapInput, SnapLink } from "./snapshot";

const LOGIN_TEXT = /^\s*(log\s?in|sign\s?in|log\s?on|sign\s?on|member login|my account)\b/i;
const LOGIN_HREF =
  /(log-?in|sign-?in|sign_in|log_in|signon|sign-on|\/session\/new|\/auth\b|\/ap\/signin)/i;
const SIGNUP = /\b(sign\s?up|register|create (an )?account|join)\b/i;
const SUBMIT_TEXT = /^\s*(log\s?in|sign\s?in|continue|next|submit|log on|sign on|go)\b/i;
const NEXT_TEXT = /^\s*(continue|next|sign\s?in|log\s?in)\b/i;
const USER_HINT = /user|e-?mail|login|account|identifier|phone|member/i;
const CODE_HINT =
  /otp|one.?time|verification|verify|2fa|two.?factor|mfa|security.?code|auth.?code|totp|passcode/i;
const CHALLENGE_TEXT =
  /verification code|verify (it'?s|that it'?s) you|two.?step|2.?step|two.?factor|authenticator app|enter the code|security check|unusual activity|confirm (it'?s|that it'?s) you/i;

/** Matches a sign-out control: a decent default for "signed in" checks. */
export const SIGNED_IN_PATTERN = "log\\s?out|sign\\s?out";

export type LoginEntry = { selector: string; text: string; href: string | null };

/** The link or button that leads to the sign-in page, if the page has one. */
export function findLoginEntry(s: PageSnapshot): LoginEntry | null {
  type Scored = LoginEntry & { score: number };
  const scored: Scored[] = [];
  const consider = (el: SnapLink | SnapButton, href: string | null) => {
    if (!el.visible || SIGNUP.test(el.text)) return;
    let score = 0;
    if (LOGIN_TEXT.test(el.text)) score += 3;
    if (href && LOGIN_HREF.test(new URL(href, s.url).pathname)) score += 2;
    if (score > 0)
      scored.push({ selector: el.selector, text: el.text, href, score: score + (href ? 1 : 0) });
  };
  for (const l of s.links) consider(l, l.href);
  for (const b of s.buttons) consider(b, null);
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  return best ? { selector: best.selector, text: best.text, href: best.href } : null;
}

export type DetectedForm = {
  /** `password`: username and password on one page. `identifier`: username first, then a password page. */
  kind: "password" | "identifier";
  username: SnapInput | null;
  password: SnapInput | null;
  submit: SnapButton | null;
};

const textOf = (i: SnapInput) =>
  [i.name, i.id, i.label, i.placeholder, i.autocomplete].filter(Boolean).join(" ");

function usernameScore(i: SnapInput): number {
  if (!i.visible || i.tag !== "input") return -1;
  if (!["text", "email", "tel", ""].includes(i.type)) return -1;
  let score = 0;
  const ac = (i.autocomplete ?? "").toLowerCase();
  if (ac.includes("username") || ac.includes("email")) score += 5;
  if (i.type === "email") score += 3;
  if (USER_HINT.test(textOf(i))) score += 2;
  if (/search|query|q\b|coupon|promo|zip|postal/i.test(textOf(i))) score -= 6;
  return score;
}

function submitScore(b: SnapButton, pattern: RegExp): number {
  if (!b.visible || SIGNUP.test(b.text)) return -1;
  let score = 0;
  if (b.type === "submit") score += 3;
  if (pattern.test(b.text)) score += 2;
  if (/forgot|reset|google|apple|facebook|microsoft|github|passkey/i.test(b.text)) score -= 4;
  return score;
}

const best = <T>(items: T[], score: (t: T) => number, min = 0): T | null => {
  let top: T | null = null;
  let topScore = min - 1;
  for (const item of items) {
    const s = score(item);
    if (s >= min && s > topScore) {
      top = item;
      topScore = s;
    }
  }
  return top;
};

/** The sign-in form on a page: username/password inputs and the submit button. */
export function detectLoginForm(s: PageSnapshot): DetectedForm | null {
  const passwords = s.inputs.filter((i) => i.tag === "input" && i.type === "password" && i.visible);
  if (passwords.length) {
    // Sign-up forms have a "new password" and often a confirmation; prefer the sign-in one.
    const byForm = new Map<number | null, SnapInput[]>();
    for (const p of passwords) byForm.set(p.form, [...(byForm.get(p.form) ?? []), p]);
    const password =
      best(
        passwords,
        (p) => {
          const ac = (p.autocomplete ?? "").toLowerCase();
          let score = 0;
          if (ac.includes("current-password")) score += 4;
          if (ac.includes("new-password")) score -= 4;
          if ((byForm.get(p.form)?.length ?? 0) > 1) score -= 3;
          return score;
        },
        -100,
      ) ?? passwords[0]!;
    const sameForm = (x: { form: number | null }) => x.form === password.form;
    const candidates = s.inputs.filter(sameForm);
    const before = candidates.slice(0, Math.max(0, candidates.indexOf(password)));
    const username = best(before.length ? before : candidates, usernameScore);
    const submit =
      best(s.buttons.filter(sameForm), (b) => submitScore(b, SUBMIT_TEXT)) ??
      best(s.buttons, (b) => (SUBMIT_TEXT.test(b.text) ? submitScore(b, SUBMIT_TEXT) : -1));
    return { kind: "password", username, password, submit };
  }
  const username = best(s.inputs, (i) => {
    const score = usernameScore(i);
    // Without a password field, only a clearly labelled identifier counts.
    return score >= 3 ? score : -1;
  });
  if (!username) return null;
  const submit =
    best(
      s.buttons.filter((b) => b.form === username.form),
      (b) => submitScore(b, NEXT_TEXT),
    ) ?? null;
  return { kind: "identifier", username, password: null, submit };
}

export type Challenge = { kind: "captcha" | "code"; detail: string };

/** A CAPTCHA or a one-time-code prompt: the person has to step in. */
export function detectChallenge(s: PageSnapshot): Challenge | null {
  if (s.captcha.length) return { kind: "captcha", detail: `CAPTCHA (${s.captcha.join(", ")})` };
  const code = s.inputs.find(
    (i) =>
      i.visible &&
      ((i.autocomplete ?? "").includes("one-time-code") ||
        (i.type !== "password" && CODE_HINT.test(textOf(i)))),
  );
  if (code)
    return { kind: "code", detail: `A code is asked for (${code.label ?? code.name ?? "input"})` };
  const text = [...s.headings, ...s.alerts].find((t) => CHALLENGE_TEXT.test(t));
  if (text) return { kind: "code", detail: text.slice(0, 200) };
  return null;
}

const css = (selector: string): Target => ({ css: selector });

export type DraftInput = {
  /** Where the site starts (the check opens it). */
  startUrl: string;
  siteDomains: string[];
  /** The page that showed the form. */
  formPage: PageSnapshot;
  form: DetectedForm;
  /** Set when the form was reached by clicking this on `entryPage`. */
  entry?: { page: PageSnapshot; selector: string } | null;
};

/**
 * A first definition from what detection found. The sign-in page is opened directly when its URL
 * is clean; when it carries a query (often one-time parameters), the draft clicks the way in
 * from the page that linked to it instead.
 */
export function draftDefinition(input: DraftInput): AuthDefinition {
  const { form, formPage, entry } = input;
  const formUrl = new URL(formPage.url);
  const viaEntry = !!entry && formUrl.search.length > 0;
  const loginUrl = viaEntry ? entry.page.url : `${formUrl.origin}${formUrl.pathname}`;
  const steps: AuthStep[] = [];
  if (viaEntry) {
    steps.push({ op: "click", target: css(entry.selector) });
    const first = form.username ?? form.password;
    if (first) steps.push({ op: "waitFor", target: css(first.selector), timeoutMs: 20_000 });
  }
  if (form.username) {
    steps.push({ op: "fill", target: css(form.username.selector), credential: "username" });
  }
  if (form.kind === "password" && form.password) {
    steps.push({ op: "fill", target: css(form.password.selector), credential: "password" });
    steps.push(
      form.submit
        ? { op: "click", target: css(form.submit.selector) }
        : { op: "press", key: "Enter", target: css(form.password.selector) },
    );
  } else {
    steps.push(
      form.submit
        ? { op: "click", target: css(form.submit.selector) }
        : { op: "press", key: "Enter", target: css(form.username!.selector) },
    );
    steps.push({ op: "waitFor", target: css("input[type=password]"), timeoutMs: 20_000 });
    steps.push({ op: "fill", target: css("input[type=password]"), credential: "password" });
    steps.push({ op: "press", key: "Enter", target: css("input[type=password]") });
  }
  const formHost = formUrl.hostname;
  const onSite = hostInDomains(formHost, input.siteDomains);
  const path = formUrl.pathname;
  return {
    version: DEFINITION_VERSION,
    strategy: "form",
    loginUrl,
    ...(onSite ? {} : { credentialDomains: [normalizeDomain(formHost)] }),
    steps,
    success: path && path !== "/" ? { urlExcludes: [path] } : { pattern: SIGNED_IN_PATTERN },
    check: { mode: "http", url: input.startUrl, pattern: SIGNED_IN_PATTERN },
  };
}

/** A definition for signing in by hand: open the page, wait for the person. */
export function manualDefinition(input: {
  startUrl: string;
  loginUrl?: string | null;
}): AuthDefinition {
  const loginUrl = input.loginUrl ?? input.startUrl;
  const path = new URL(loginUrl).pathname;
  return {
    version: DEFINITION_VERSION,
    strategy: "manual",
    loginUrl,
    steps: [],
    success: path && path !== "/" ? { urlExcludes: [path] } : { pattern: SIGNED_IN_PATTERN },
    check: { mode: "http", url: input.startUrl, pattern: SIGNED_IN_PATTERN },
  };
}
