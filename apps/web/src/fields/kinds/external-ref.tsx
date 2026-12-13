import { Input } from "@scrapbook/ui/components/input";
import { externalRefUrl, type FieldDefOfKind, type FieldValue } from "@scrapbook/fields/defs";

import { OptionRow, RawValue } from "../shared";
import type { FieldKindUi } from "../types";
import { OutLink } from "./url";

type Ref = FieldValue<"externalRef">;

function asRef(value: unknown): Ref | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Partial<Ref>;
  return { provider: String(v.provider ?? ""), id: String(v.id ?? ""), url: v.url };
}

function linkOf(field: FieldDefOfKind<"externalRef">, ref: Ref): string | undefined {
  return (ref.id && externalRefUrl(field, ref.id)) || ref.url;
}

export const externalRef: FieldKindUi<"externalRef"> = {
  defaultOptions: () => ({}),
  sortable: false,
  Widget: ({ id, field, value, onChange, invalid }) => {
    const fixed = field.options.provider;
    const ref = asRef(value) ?? { provider: fixed ?? "", id: "" };
    const provider = fixed ?? ref.provider;
    const set = (next: Partial<Ref>) => {
      const merged = { ...ref, provider, ...next };
      if (!merged.id && !(fixed ? "" : merged.provider)) return onChange(null);
      const out: Ref = { provider: merged.provider, id: merged.id };
      if (merged.url && !field.options.urlTemplate) out.url = merged.url;
      onChange(out);
    };
    const link = linkOf(field, { ...ref, provider });
    return (
      <div className="grid gap-1">
        <div className="flex items-center gap-2">
          <Input
            aria-label="Provider"
            placeholder="provider"
            className="max-w-40"
            value={provider}
            disabled={!!fixed}
            onChange={(e) => set({ provider: e.target.value })}
          />
          <Input
            id={id}
            aria-label="Id"
            placeholder="id"
            value={ref.id}
            aria-invalid={invalid || undefined}
            onChange={(e) => set({ id: e.target.value })}
          />
        </div>
        {link && (
          <span className="text-muted-foreground text-xs">
            <OutLink href={link}>{link}</OutLink>
          </span>
        )}
        {value != null && !asRef(value) && <RawValue value={value} />}
      </div>
    );
  },
  Cell: ({ field, value }) => {
    if (value == null) return null;
    const ref = asRef(value);
    if (!ref) return <RawValue value={value} />;
    const label = `${ref.provider}:${ref.id}`;
    const link = linkOf(field, ref);
    return link ? <OutLink href={link}>{label}</OutLink> : <span>{label}</span>;
  },
  OptionsEditor: ({ field, onChange }) => (
    <div className="grid gap-2 sm:grid-cols-[1fr_2fr]">
      <OptionRow label="Provider (fixed)">
        <Input
          value={field.options.provider ?? ""}
          placeholder="Any"
          onChange={(e) => onChange({ ...field.options, provider: e.target.value || undefined })}
        />
      </OptionRow>
      <OptionRow label="Link template">
        <Input
          value={field.options.urlTemplate ?? ""}
          placeholder="https://example.org/item/{id}"
          onChange={(e) => onChange({ ...field.options, urlTemplate: e.target.value || undefined })}
        />
      </OptionRow>
    </div>
  ),
};
