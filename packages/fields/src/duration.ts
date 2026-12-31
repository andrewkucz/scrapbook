/** Duration helpers shared by the `duration` kind and its widgets. Pure, so clients can import it. */

export const DURATION_UNITS = ["seconds", "minutes", "hours", "days"] as const;
export type DurationUnit = (typeof DURATION_UNITS)[number];

export const UNIT_SECONDS: Record<DurationUnit, number> = {
  seconds: 1,
  minutes: 60,
  hours: 3600,
  days: 86_400,
};

const WORDS: [RegExp, DurationUnit][] = [
  [/^(s|secs?|seconds?)$/, "seconds"],
  [/^(m|mins?|minutes?)$/, "minutes"],
  [/^(h|hrs?|hours?)$/, "hours"],
  [/^(d|days?)$/, "days"],
];

/**
 * Text → a number of `unit`s, or null: "90" (in `unit`), "1:30" (h:mm), "1:30:00", "1h 30m",
 * "2 days", "1h30", "PT1H30M".
 */
export function parseDuration(text: string, unit: DurationUnit): number | null {
  let t = text.trim().toLowerCase();
  if (/^(\d+\.?\d*|\.\d+)$/.test(t)) return Number(t);
  const per = UNIT_SECONDS[unit];
  const clock = /^(\d+):([0-5]\d)(?::([0-5]\d))?$/.exec(t);
  if (clock) {
    return (Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3] ?? 0)) / per;
  }
  // ISO 8601: drop the markers and the rest reads like "1h30m". Years and months have no
  // fixed length, and "P1M" would read as a minute.
  if (/^p[\dt]/.test(t)) {
    if (/^p[^t]*[ymw]/.test(t)) return null;
    t = t.slice(1).replace("t", " ");
  }
  const parts = [...t.matchAll(/(\d+(?:\.\d+)?)\s*([a-z]*)/g)];
  if (!parts.length || t.replace(/(\d+(?:\.\d+)?)\s*([a-z]*)/g, "").replace(/[\s,]|and/g, "")) {
    return null;
  }
  let seconds = 0;
  let previous: DurationUnit | null = null;
  for (const [, amount, word] of parts) {
    // A bare number after hours is minutes ("1h30").
    const u: DurationUnit | undefined = word
      ? WORDS.find(([re]) => re.test(word))?.[1]
      : previous === "hours"
        ? "minutes"
        : undefined;
    // Largest first, each unit once: "30m 1h 5m" is more likely a mistake.
    if (!u || (previous && UNIT_SECONDS[u] >= UNIT_SECONDS[previous])) return null;
    seconds += Number(amount) * UNIT_SECONDS[u];
    previous = u;
  }
  return seconds / per;
}

/** "1h 30m", "45s", "3d 4h": days only from two days up. Rounded to whole seconds. */
export function durationText(value: number, unit: DurationUnit): string {
  let rest = Math.round(Math.abs(value) * UNIT_SECONDS[unit]);
  if (rest === 0) return `0${unit[0]}`;
  const out: string[] = [];
  const take = (size: number, suffix: string) => {
    const n = Math.floor(rest / size);
    rest -= n * size;
    if (n) out.push(`${n}${suffix}`);
  };
  if (rest >= 2 * UNIT_SECONDS.days) take(UNIT_SECONDS.days, "d");
  take(3600, "h");
  take(60, "m");
  take(1, "s");
  return (value < 0 ? "-" : "") + out.join(" ");
}
