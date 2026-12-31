/** Money helpers shared by the `money` kind and its widgets. Pure, so clients can import it. */

/** Symbols that name one currency. "$" and "¥" are shared by several, so they never conflict. */
const SYMBOLS: Record<string, string> = {
  "€": "EUR",
  "£": "GBP",
  "₹": "INR",
  "₩": "KRW",
  "₺": "TRY",
};

/**
 * Reads an amount as people and exports write it: "$1,234.50", "1.234,50 €", "USD 12", "(5.00)".
 * Text naming another currency than `currency` is refused, never relabelled.
 */
export function parseMoney(
  text: string,
  currency: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  let t = text.trim();
  const code = /(?:^|[^A-Za-z])([A-Za-z]{3})(?:$|[^A-Za-z])/.exec(t)?.[1]?.toUpperCase();
  const symbol = Object.keys(SYMBOLS).find((s) => t.includes(s));
  const named = code ?? (symbol ? SYMBOLS[symbol] : undefined);
  if (named && named !== currency) return fail(`"${text}" is not in ${currency}`);
  t = t.replace(/[A-Za-z]{3}/, "").replace(/[$¥€£₹₩₺\s\u00a0\u202f']/g, "");
  let negative = false;
  if (/^\(.*\)$/.test(t)) {
    negative = true;
    t = t.slice(1, -1);
  }
  t = t.replace("−", "-");
  const digits = plainDecimal(t);
  const n = Number(digits);
  if (digits === null || !Number.isFinite(n)) return fail(`"${text}" is not an amount`);
  return { ok: true, value: negative ? -n : n };
}

/** "1,234.50", "1.234,50" or "12,5" → "1234.50", "1234.50", "12.5"; null if it isn't a number. */
function plainDecimal(t: string): string | null {
  if (/^-?(\d+\.?\d*|\.\d+)$/.test(t)) return t;
  if (/^-?\d{1,3}(,\d{3})+(\.\d*)?$/.test(t)) return t.replaceAll(",", "");
  if (/^-?\d{1,3}(\.\d{3})+,\d*$/.test(t) || /^-?\d{1,3}(\.\d{3}){2,}$/.test(t)) {
    return t.replaceAll(".", "").replace(",", ".");
  }
  if (/^-?\d+,\d{1,2}$/.test(t)) return t.replace(",", ".");
  return null;
}

/** "$1,234.50" in the reader's locale. Codes Intl doesn't know still print ("12 XBT"). */
export function formatMoney(amount: number, currency: string, locale?: string): string {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency }).format(amount);
  } catch {
    return `${amount} ${currency}`;
  }
}
