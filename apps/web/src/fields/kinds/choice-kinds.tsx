import { NativeSelect, NativeSelectOption } from "@scrapbook/ui/components/native-select";

import { ChoiceCell, ChoicesEditor, ChoiceToggles } from "../choices";
import { asString } from "../shared";
import type { FieldKindUi } from "../types";

export const select: FieldKindUi<"select"> = {
  defaultOptions: () => ({ choices: [] }),
  sortable: true,
  Widget: ({ id, field, value, onChange, invalid }) => {
    const v = asString(value);
    const known = field.options.choices.some((c) => c.key === v);
    return (
      <NativeSelect
        id={id}
        value={v}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
      >
        <NativeSelectOption value="">—</NativeSelectOption>
        {field.options.choices.map((c) => (
          <NativeSelectOption key={c.key} value={c.key}>
            {c.label}
          </NativeSelectOption>
        ))}
        {v && !known && <NativeSelectOption value={v}>{v} (not a choice)</NativeSelectOption>}
      </NativeSelect>
    );
  },
  Cell: ChoiceCell,
  OptionsEditor: ChoicesEditor,
};

export const multiSelect: FieldKindUi<"multiSelect"> = {
  defaultOptions: () => ({ choices: [] }),
  sortable: false,
  Widget: (props) => <ChoiceToggles {...props} multiple />,
  Cell: ChoiceCell,
  OptionsEditor: ChoicesEditor,
};

/** Ordered lifecycle: a segmented control in choice order. */
export const status: FieldKindUi<"status"> = {
  defaultOptions: () => ({ choices: [] }),
  sortable: true,
  Widget: (props) => <ChoiceToggles {...props} multiple={false} />,
  Cell: ChoiceCell,
  OptionsEditor: ChoicesEditor,
};
