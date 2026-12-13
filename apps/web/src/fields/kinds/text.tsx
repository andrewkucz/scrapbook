import { Input } from "@scrapbook/ui/components/input";

import { asString, OptionalNumberInput, OptionRow, RawValue } from "../shared";
import type { FieldKindUi } from "../types";

export const text: FieldKindUi<"text"> = {
  defaultOptions: () => ({}),
  sortable: true,
  Widget: ({ id, field, value, onChange, invalid }) => (
    <Input
      id={id}
      value={asString(value)}
      maxLength={field.options.maxLength}
      aria-invalid={invalid || undefined}
      onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
    />
  ),
  Cell: ({ value }) =>
    value == null ? null : typeof value === "string" ? (
      <span className="line-clamp-1">{value}</span>
    ) : (
      <RawValue value={value} />
    ),
  OptionsEditor: ({ field, onChange }) => (
    <OptionRow label="Max length">
      <OptionalNumberInput
        value={field.options.maxLength}
        placeholder="No limit"
        onChange={(maxLength) => onChange({ ...field.options, maxLength })}
      />
    </OptionRow>
  ),
};
