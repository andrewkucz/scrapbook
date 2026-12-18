/**
 * What the bridge reports about a page and a browser session. Snapshots describe structure only:
 * the bridge never reads input values, and link and form URLs lose their query values, so a
 * snapshot is safe to store and (outlined) to show a model.
 */
import { z } from "zod";

export type SnapInput = {
  /** A CSS selector that finds this element. */
  selector: string;
  tag: "input" | "select" | "textarea";
  type: string;
  name: string | null;
  id: string | null;
  autocomplete: string | null;
  label: string | null;
  placeholder: string | null;
  required: boolean;
  visible: boolean;
  /** Index into `forms`. */
  form: number | null;
};

export type SnapButton = {
  selector: string;
  text: string;
  type: string | null;
  visible: boolean;
  form: number | null;
};

export type SnapLink = { selector: string; text: string; href: string; visible: boolean };

export type SnapForm = { selector: string; action: string | null; method: string };

export type PageSnapshot = {
  url: string;
  title: string;
  forms: SnapForm[];
  inputs: SnapInput[];
  buttons: SnapButton[];
  links: SnapLink[];
  headings: string[];
  /** Error and status messages (`role=alert`, `aria-live`, `.error`…). */
  alerts: string[];
  /** Hosts of embedded frames. */
  frames: string[];
  /** CAPTCHA providers seen on the page (recaptcha, hcaptcha, turnstile…). */
  captcha: string[];
};

/** Playwright's storage state: cookies plus per-origin local storage (and IndexedDB). */
export const storageCookieSchema = z.object({
  name: z.string(),
  value: z.string(),
  domain: z.string(),
  path: z.string(),
  /** Unix seconds; -1 for a session cookie. */
  expires: z.number(),
  httpOnly: z.boolean(),
  secure: z.boolean(),
  sameSite: z.enum(["Strict", "Lax", "None"]),
});
export type StorageCookie = z.infer<typeof storageCookieSchema>;

export const storageStateSchema = z.object({
  cookies: z.array(storageCookieSchema),
  origins: z.array(
    z
      .object({
        origin: z.string(),
        localStorage: z.array(z.object({ name: z.string(), value: z.string() })),
      })
      .passthrough(),
  ),
});
export type StorageState = z.infer<typeof storageStateSchema>;

export const EMPTY_STORAGE_STATE: StorageState = { cookies: [], origins: [] };

/** Request metadata the bridge keeps per browser session (no bodies, no header values). */
export type NetworkEntry = {
  method: string;
  url: string;
  status: number | null;
  resourceType: string;
  /** Names only: values can carry tokens. */
  requestHeaders: string[];
  contentType: string | null;
  redirectedFrom: string | null;
  at: number;
};

export type PageInfo = { url: string; title: string };
