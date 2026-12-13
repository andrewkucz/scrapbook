import { Input } from "@scrapbook/ui/components/input";

import { asString, RawValue } from "../shared";
import type { FieldKindUi } from "../types";

export const image: FieldKindUi<"image"> = {
  defaultOptions: () => ({}),
  sortable: false,
  Widget: ({ id, value, onChange, invalid }) => {
    const v = asString(value);
    return (
      <div className="grid gap-2">
        <Input
          id={id}
          type="url"
          placeholder="https://…/image.jpg"
          value={v}
          aria-invalid={invalid || undefined}
          onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
        />
        {/^https?:\/\//.test(v) && (
          <img src={v} alt="" className="bg-muted max-h-40 w-fit max-w-full object-contain" />
        )}
      </div>
    );
  },
  Cell: ({ value }) =>
    value == null ? null : typeof value === "string" ? (
      <img src={value} alt="" loading="lazy" className="bg-muted size-8 object-cover" />
    ) : (
      <RawValue value={value} />
    ),
};
