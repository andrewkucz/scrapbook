/** Pure helpers for email intake (ADR 0028): what the inbox shows about a mailed item. */

export type EmailSource = { purpose: string; from: string | null };

/** The purpose and sender of an item captured from mail; null for other sources. */
export function emailSource(source: Record<string, unknown>): EmailSource | null {
  if (source.kind !== "email") return null;
  const purpose = typeof source.purpose === "string" && source.purpose ? source.purpose : "email";
  const from =
    typeof source.from === "string" && source.from
      ? source.from
      : typeof source.fromName === "string" && source.fromName
        ? source.fromName
        : null;
  return { purpose, from };
}

/** "Email · bills · from a@b.c", or without the sender when it's unknown. */
export function emailLabel(email: EmailSource): string {
  return ["Email", email.purpose, email.from ? `from ${email.from}` : null]
    .filter(Boolean)
    .join(" · ");
}
