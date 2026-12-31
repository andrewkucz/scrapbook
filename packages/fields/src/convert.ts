/**
 * Converters between field kinds (ADR 0004: kind changes go through the converter, with a
 * preview, and failures are flagged rather than dropped). Text is the pivot; a few direct
 * paths keep structure where text would lose it.
 */
import { toWallClock } from "./datetime";
import { type FieldDef, isEmptyValue } from "./defs";
import { type Parsed, kindOf } from "./kinds";

export function convertValue(value: unknown, from: FieldDef, to: FieldDef): Parsed {
  if (isEmptyValue(value)) return { ok: true, value: undefined };
  if (
    from.kind === to.kind &&
    from.kind !== "select" &&
    from.kind !== "multiSelect" &&
    from.kind !== "status"
  ) {
    return { ok: true, value };
  }
  if (from.kind === "relation" || to.kind === "relation") {
    return from.kind === to.kind
      ? { ok: true, value }
      : { ok: false, error: "Relations can only convert to relations" };
  }
  // Its text is only the name: converting would lose the file, which then gets cleaned up.
  if (from.kind === "file") return { ok: false, error: "Files can't become another kind" };
  // Choice kinds: keep keys that exist in the target, else match by label.
  if (to.kind === "multiSelect" && Array.isArray(value)) {
    const out: string[] = [];
    for (const item of value) {
      const r = convertValue(
        item,
        { ...from, kind: "text", options: {} } as FieldDef,
        {
          ...to,
          kind: "select",
        } as FieldDef,
      );
      if (!r.ok) return r;
      out.push(r.value as string);
    }
    return { ok: true, value: out };
  }
  if (to.kind === "multiSelect" && (from.kind === "select" || from.kind === "status")) {
    const r = convertValue(value, from, { ...to, kind: "select" } as FieldDef);
    return r.ok ? { ok: true, value: [r.value] } : r;
  }
  if (
    from.kind === "multiSelect" &&
    Array.isArray(value) &&
    (to.kind === "select" || to.kind === "status")
  ) {
    if (value.length !== 1) return { ok: false, error: `${value.length} choices can't become one` };
    return convertValue(value[0], { ...from, kind: "select" } as FieldDef, to);
  }
  if ((to.kind === "select" || to.kind === "status") && typeof value === "string") {
    if (to.options.choices.some((c) => c.key === value)) return { ok: true, value };
  }
  // The day a moment falls on depends on the zone; its UTC text would give the wrong one.
  if (from.kind === "datetime" && to.kind === "date" && typeof value === "string") {
    const wall = toWallClock(value, from.options.timeZone);
    if (wall) return { ok: true, value: wall.slice(0, 10) };
  }
  const text = kindOf(from).toText(value, from);
  if (text === null) return { ok: false, error: "No text form to convert from" };
  return kindOf(to).fromText(text, to);
}
