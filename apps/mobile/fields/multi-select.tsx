import { LabeledContent, Menu, Toggle } from "@expo/ui/swift-ui";
import { menuActionDismissBehavior } from "@expo/ui/swift-ui/modifiers";
import { choiceLabel } from "@scrapbook/fields/defs";

import { FieldLabel } from "./label";
import type { WidgetProps } from "./types";

/** A menu of checkmarked choices that stays open while toggling. */
export function MultiSelectWidget({ field, value, onChange }: WidgetProps<"multiSelect">) {
  const selected = Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : [];
  const choices = field.options.choices;
  // Keep selected keys that aren't (or are no longer) choices, so they can be unticked.
  const extra = selected.filter((k) => !choices.some((c) => c.key === k));

  function toggle(key: string, on: boolean) {
    const next = on ? [...selected, key] : selected.filter((k) => k !== key);
    // Store in choice order so the value doesn't depend on tap order.
    const order = [...choices.map((c) => c.key), ...extra];
    next.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    onChange(next.length ? next : null);
  }

  const summary = selected.length ? selected.map((k) => choiceLabel(field, k)).join(", ") : "None";

  return (
    <LabeledContent label={<FieldLabel field={field} />}>
      <Menu label={summary} modifiers={[menuActionDismissBehavior("disabled")]}>
        {[
          ...choices.map((c) => ({ key: c.key, label: c.label })),
          ...extra.map((k) => ({ key: k, label: `${k} (not a choice)` })),
        ].map((c) => (
          <Toggle
            key={c.key}
            label={c.label}
            isOn={selected.includes(c.key)}
            onIsOnChange={(on) => toggle(c.key, on)}
          />
        ))}
      </Menu>
    </LabeledContent>
  );
}
