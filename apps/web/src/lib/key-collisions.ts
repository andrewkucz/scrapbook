/** A field as far as key collisions go: its key, and a name to show. */
type KeyedField = { key: string; name: string };

/** Quotes and joins names: `"A"`, `"A" and "B"`, `"A", "B" and "C"`. */
function quoteList(names: string[]): string {
  const quoted = names.map((n) => `"${n}"`);
  return quoted.length < 2
    ? (quoted[0] ?? "")
    : `${quoted.slice(0, -1).join(", ")} and ${quoted.at(-1)}`;
}

/**
 * Field keys that clash when a type is created from traits: between two or more of the
 * picked traits, or between a trait and the type's own fields. One message per clash, naming
 * the traits and the key. `traits` is in the order the user picked them.
 */
export function traitKeyCollisions(
  traits: Array<{ name: string; fields: KeyedField[] }>,
  ownFields: KeyedField[],
): string[] {
  const byKey = new Map<string, string[]>();
  for (const t of traits) {
    for (const key of new Set(t.fields.map((f) => f.key))) {
      byKey.set(key, [...(byKey.get(key) ?? []), t.name]);
    }
  }
  const messages: string[] = [];
  for (const [key, names] of byKey) {
    if (names.length > 1) {
      const verb = names.length === 2 ? "both" : "all";
      messages.push(`Traits ${quoteList(names)} ${verb} have a field with key "${key}".`);
    }
  }
  for (const f of ownFields) {
    const names = byKey.get(f.key);
    if (names) {
      const which = names.length === 1 ? "trait" : "traits";
      messages.push(
        `Field "${f.name || f.key}" has key "${f.key}", which ${which} ${quoteList(names)} also ${names.length === 1 ? "has" : "have"}.`,
      );
    }
  }
  return messages;
}
