import { Input } from "@scrapbook/ui/components/input";

import { asString, RawValue } from "../shared";
import type { FieldKindUi } from "../types";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Formats YYYY-MM-DD without timezone drift. */
export function formatDate(value: string): string {
  const [y, m, d] = value.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export const date: FieldKindUi<"date"> = {
  defaultOptions: () => ({}),
  sortable: true,
  Widget: ({ id, value, onChange, invalid }) => (
    <Input
      id={id}
      type="date"
      className="max-w-48"
      value={asString(value)}
      aria-invalid={invalid || undefined}
      onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
    />
  ),
  Cell: ({ value }) =>
    value == null ? null : typeof value === "string" && ISO_DATE.test(value) ? (
      <span className="whitespace-nowrap">{formatDate(value)}</span>
    ) : (
      <RawValue value={value} />
    ),
};
