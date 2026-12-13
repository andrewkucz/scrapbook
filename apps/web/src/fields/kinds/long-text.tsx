import { Textarea } from "@scrapbook/ui/components/textarea";

import { asString, RawValue } from "../shared";
import type { FieldKindUi } from "../types";

export const longText: FieldKindUi<"longText"> = {
  defaultOptions: () => ({}),
  sortable: true,
  Widget: ({ id, value, onChange, invalid }) => (
    <Textarea
      id={id}
      rows={4}
      value={asString(value)}
      aria-invalid={invalid || undefined}
      onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
    />
  ),
  Cell: ({ value }) =>
    value == null ? null : typeof value === "string" ? (
      <span className="line-clamp-1 max-w-xs">{value}</span>
    ) : (
      <RawValue value={value} />
    ),
};
