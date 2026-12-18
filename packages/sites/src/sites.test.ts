/** Pure helpers for sites: domains, definitions, detection, cookies, TOTP, redaction. */
import { describe, expect, it } from "vite-plus/test";

import { applySetCookies, cookieHeaderFor, parseSetCookie } from "./cookies";
import {
  type AuthDefinition,
  checkDefinitionDomains,
  parseDefinition,
  renderHeaderTemplate,
  unobservedCredentialDomains,
} from "./definition";
import { detectChallenge, detectLoginForm, draftDefinition, findLoginEntry } from "./detect";
import { hostInDomains, isPrivateHost, normalizeDomain, urlInDomains } from "./domains";
import { outlineSnapshot, stripUrl } from "./outline";
import { commandSchema } from "./protocol";
import { scrubSecrets } from "./redact";
import type { PageSnapshot, SnapInput, StorageCookie } from "./snapshot";
import { decodeBase32, totp, totpSecretFrom } from "./totp";

const input = (over: Partial<SnapInput>): SnapInput => ({
  selector: "#x",
  tag: "input",
  type: "text",
  name: null,
  id: null,
  autocomplete: null,
  label: null,
  placeholder: null,
  required: false,
  visible: true,
  form: 0,
  ...over,
});

const snapshot = (over: Partial<PageSnapshot>): PageSnapshot => ({
  url: "https://shop.example.com/",
  title: "Shop",
  forms: [],
  inputs: [],
  buttons: [],
  links: [],
  headings: [],
  alerts: [],
  frames: [],
  captcha: [],
  ...over,
});

const definition = (over: Partial<AuthDefinition> = {}): AuthDefinition => ({
  version: 1,
  strategy: "form",
  loginUrl: "https://shop.example.com/login",
  steps: [
    { op: "fill", target: { css: "#email" }, credential: "username" },
    { op: "fill", target: { css: "#password" }, credential: "password" },
    { op: "press", key: "Enter" },
  ],
  success: { urlExcludes: ["/login"] },
  check: { mode: "http", url: "https://shop.example.com/account", pattern: "sign out" },
  ...over,
});

describe("domains", () => {
  it("covers a domain and its subdomains only", () => {
    expect(normalizeDomain(" WWW.Example.COM. ")).toBe("example.com");
    expect(hostInDomains("example.com", ["example.com"])).toBe(true);
    expect(hostInDomains("login.example.com", ["example.com"])).toBe(true);
    expect(hostInDomains("badexample.com", ["example.com"])).toBe(false);
    expect(hostInDomains("example.com.evil.test", ["example.com"])).toBe(false);
    expect(urlInDomains("ftp://example.com/x", ["example.com"])).toBe(false);
    expect(urlInDomains("not a url", ["example.com"])).toBe(false);
  });

  it("knows private hosts", () => {
    for (const h of [
      "localhost",
      "127.0.0.1",
      "10.1.2.3",
      "192.168.0.1",
      "172.20.0.1",
      "printer.local",
      "[::1]",
      "fd00::1",
      "169.254.1.1",
      "nas.home.arpa",
    ]) {
      expect(isPrivateHost(h), h).toBe(true);
    }
    for (const h of ["example.com", "8.8.8.8", "172.32.0.1", "2001:db8::1"]) {
      expect(isPrivateHost(h), h).toBe(false);
    }
  });
});

describe("sign-in definitions", () => {
  it("accepts a valid definition and explains invalid ones", () => {
    expect(parseDefinition(definition()).ok).toBe(true);
    const bad = parseDefinition({
      ...definition(),
      steps: [{ op: "fill", target: { css: "#a" }, credential: "password", value: "x" }],
      success: {},
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.issues.map((i) => i.path)).toEqual(expect.arrayContaining(["steps.0", "success"]));
    }
    // Manual sign-ins never type credentials; there's no step that runs code.
    expect(parseDefinition(definition({ strategy: "manual" })).ok).toBe(false);
    expect(parseDefinition({ ...definition(), steps: [{ op: "eval", script: "1" }] }).ok).toBe(
      false,
    );
    expect(parseDefinition(definition({ credentialDomains: ["com"] })).ok).toBe(false);
  });

  it("keeps pages and checks on the site's domains", () => {
    expect(checkDefinitionDomains(definition(), ["example.com"])).toEqual([]);
    const issues = checkDefinitionDomains(
      definition({
        loginUrl: "https://idp.test/login",
        steps: [{ op: "goto", url: "https://elsewhere.test/" }],
        check: { mode: "http", url: "https://idp.test/me", status: 200 },
      }),
      ["example.com"],
    );
    expect(issues.map((i) => i.path)).toEqual(["loginUrl", "steps.0.url", "check.url"]);
    // An identity provider is allowed for the sign-in page once it's a credential domain.
    expect(
      checkDefinitionDomains(
        definition({ loginUrl: "https://idp.test/login", credentialDomains: ["idp.test"] }),
        ["example.com"],
      ),
    ).toEqual([]);
  });

  it("only lets AI drafts send credentials to hosts the inspection saw", () => {
    const def = definition({ credentialDomains: ["idp.test", "shop.example.com"] });
    expect(unobservedCredentialDomains(def, ["example.com"], ["idp.test"])).toEqual([]);
    expect(unobservedCredentialDomains(def, ["example.com"], [])).toEqual(["idp.test"]);
    expect(unobservedCredentialDomains(def, ["example.com"], ["login.idp.test"])).toEqual([
      "idp.test",
    ]);
  });

  it("renders header templates from session state", () => {
    const values = {
      cookie: (n: string) => (n === "csrf" ? "abc" : null),
      localStorage: () => "tok",
    };
    expect(renderHeaderTemplate("Bearer {{localStorage.token}}", values)).toBe("Bearer tok");
    expect(renderHeaderTemplate("{{cookie.csrf}}", values)).toBe("abc");
    expect(renderHeaderTemplate("{{cookie.missing}}", values)).toBeNull();
  });
});

describe("detection", () => {
  const formPage = snapshot({
    url: "https://shop.example.com/login",
    forms: [{ selector: "form", action: "https://shop.example.com/login", method: "post" }],
    inputs: [
      input({
        selector: "#email",
        type: "email",
        name: "email",
        autocomplete: "username",
        label: "Email",
      }),
      input({ selector: "#password", type: "password", name: "password", label: "Password" }),
      input({ selector: "#q", type: "search", name: "q", form: null }),
    ],
    buttons: [
      { selector: "button[type=submit]", text: "Sign in", type: "submit", visible: true, form: 0 },
    ],
  });

  it("finds the way in and the form", () => {
    const home = snapshot({
      links: [
        {
          selector: "a.join",
          text: "Sign up",
          href: "https://shop.example.com/register",
          visible: true,
        },
        {
          selector: "a.login",
          text: "Log in",
          href: "https://shop.example.com/login",
          visible: true,
        },
      ],
    });
    expect(findLoginEntry(home)?.selector).toBe("a.login");
    const form = detectLoginForm(formPage);
    expect(form).toMatchObject({ kind: "password" });
    expect(form?.username?.selector).toBe("#email");
    expect(form?.password?.selector).toBe("#password");
  });

  it("spots CAPTCHAs and code prompts", () => {
    expect(detectChallenge(snapshot({ captcha: ["reCAPTCHA"] }))?.kind).toBe("captcha");
    expect(
      detectChallenge(
        snapshot({ inputs: [input({ autocomplete: "one-time-code", label: "Code" })] }),
      )?.kind,
    ).toBe("code");
    expect(detectChallenge(formPage)).toBeNull();
  });

  it("drafts a definition that opens a clean sign-in URL", () => {
    const form = detectLoginForm(formPage)!;
    const def = draftDefinition({
      startUrl: "https://shop.example.com/",
      siteDomains: ["example.com"],
      formPage,
      form,
    });
    expect(parseDefinition(def).ok).toBe(true);
    expect(def.loginUrl).toBe("https://shop.example.com/login");
    expect(def.credentialDomains).toBeUndefined();
    expect(
      def.steps.filter((s) => s.op === "fill").map((s) => (s.op === "fill" ? s.credential : null)),
    ).toEqual(["username", "password"]);
  });

  it("names the identity provider when the form is on another domain", () => {
    const idpPage = { ...formPage, url: "https://login.idp.test/authorize?client_id=…&state=…" };
    const entryPage = snapshot({
      links: [
        {
          selector: "a.login",
          text: "Log in",
          href: "https://shop.example.com/login",
          visible: true,
        },
      ],
    });
    const def = draftDefinition({
      startUrl: "https://shop.example.com/",
      siteDomains: ["example.com"],
      formPage: idpPage,
      form: detectLoginForm(idpPage)!,
      entry: { page: entryPage, selector: "a.login" },
    });
    // One-time parameters: start from the page that links to the sign-in instead.
    expect(def.loginUrl).toBe("https://shop.example.com/");
    expect(def.steps[0]).toMatchObject({ op: "click", target: { css: "a.login" } });
    expect(def.credentialDomains).toEqual(["login.idp.test"]);
    expect(checkDefinitionDomains(def, ["example.com"])).toEqual([]);
  });

  it("outlines pages without values or query strings", () => {
    expect(stripUrl("https://x.test/cb?code=SECRET&state=abc#frag")).toBe(
      "https://x.test/cb?code=…&state=…",
    );
    const outline = outlineSnapshot(formPage);
    expect(outline).toContain("#password");
    expect(outline).toContain("input[type=password]");
  });
});

describe("cookies", () => {
  const now = Date.UTC(2026, 0, 1);
  const cookie = (over: Partial<StorageCookie>): StorageCookie => ({
    name: "sid",
    value: "1",
    domain: ".example.com",
    path: "/",
    expires: -1,
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    ...over,
  });

  it("sends cookies by domain, path, scheme and expiry", () => {
    const jar = [
      cookie({}),
      cookie({ name: "host", domain: "shop.example.com" }),
      cookie({ name: "admin", path: "/admin" }),
      cookie({ name: "old", expires: now / 1000 - 10 }),
      cookie({ name: "other", domain: "other.test" }),
    ];
    expect(cookieHeaderFor(jar, "https://shop.example.com/cart", now)).toBe("sid=1; host=1");
    expect(cookieHeaderFor(jar, "https://api.example.com/admin/x", now)).toBe("admin=1; sid=1");
    expect(cookieHeaderFor(jar, "http://shop.example.com/", now)).toBeNull();
  });

  it("applies rotated and deleted cookies", () => {
    const url = "https://shop.example.com/account";
    expect(
      parseSetCookie("sid=2; Domain=example.com; Path=/; Secure; HttpOnly", url, now),
    ).toMatchObject({
      name: "sid",
      value: "2",
      domain: ".example.com",
    });
    // A site can't set cookies for someone else's domain.
    expect(parseSetCookie("x=1; Domain=evil.test", url, now)).toBeNull();
    const rotated = applySetCookies([cookie({})], url, ["sid=2; Domain=example.com; Path=/"], now);
    expect(rotated.changed).toBe(true);
    expect(rotated.cookies.map((c) => c.value)).toEqual(["2"]);
    const deleted = applySetCookies(
      [cookie({})],
      url,
      ["sid=; Domain=example.com; Path=/; Max-Age=0"],
      now,
    );
    expect(deleted.cookies).toEqual([]);
  });
});

describe("TOTP", () => {
  // RFC 6238 test secret ("12345678901234567890"), SHA-1, 8 digits.
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

  it("matches the RFC 6238 vectors", () => {
    expect(decodeBase32(secret).toString()).toBe("12345678901234567890");
    expect(totp(secret, 59_000, 8)).toBe("94287082");
    expect(totp(secret, 1_111_111_109_000, 8)).toBe("07081804");
    expect(totp(secret, 1_234_567_890_000, 8)).toBe("89005924");
    expect(totp(secret, 59_000)).toBe("287082");
  });

  it("reads otpauth URIs", () => {
    expect(totpSecretFrom(`otpauth://totp/Shop:me?secret=${secret}&issuer=Shop`)).toBe(secret);
  });
});

describe("redaction and the protocol", () => {
  it("scrubs secrets, also URL-encoded", () => {
    expect(scrubSecrets("pw=p@ss word&u=p%40ss%20word", ["p@ss word"])).toBe("pw=••••&u=••••");
  });

  it("allows only the known commands", () => {
    expect(
      commandSchema.safeParse({ op: "navigate", session: "s1", url: "https://x.test" }).success,
    ).toBe(true);
    expect(
      commandSchema.safeParse({ op: "evaluate", session: "s1", script: "fetch('/')" }).success,
    ).toBe(false);
    expect(
      commandSchema.safeParse({ op: "open", session: "../etc", domains: ["x.test"] }).success,
    ).toBe(false);
  });
});
