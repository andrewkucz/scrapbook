import { Badge } from "@scrapbook/ui/components/badge";
import { Button } from "@scrapbook/ui/components/button";
import { Input } from "@scrapbook/ui/components/input";
import { cn } from "@scrapbook/ui/lib/utils";
import { type Choice, choiceLabel, toKey } from "@scrapbook/fields/defs";
import type { FieldDefOfKind } from "@scrapbook/fields/defs";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useState } from "react";

import { asStringArray, RawValue } from "./shared";
import type { CellProps, OptionsEditorProps, WidgetProps } from "./types";

type ChoiceKind = "select" | "multiSelect" | "status";
type ChoiceField = FieldDefOfKind<ChoiceKind>;

function uniqueKey(base: string, taken: Set<string>): string {
  let key = base;
  for (let i = 2; taken.has(key); i++) key = `${base.slice(0, 36)}_${i}`;
  return key;
}

/**
 * Choices for select / multiSelect / status. Keys derive from labels for new choices; saved
 * choices keep their key so stored values stay valid. Order matters for status.
 */
export function ChoicesEditor<K extends ChoiceKind>(props: OptionsEditorProps<K>) {
  const field = props.field as ChoiceField;
  const onChange = props.onChange as (options: ChoiceField["options"]) => void;
  const original = props.original;
  const [draft, setDraft] = useState("");
  const choices = field.options.choices;
  const savedKeys = new Set(
    original && "choices" in original.options ? original.options.choices.map((c) => c.key) : [],
  );
  const set = (next: Choice[]) => onChange({ ...field.options, choices: next });

  const add = () => {
    const label = draft.trim();
    if (!label) return;
    const key = uniqueKey(toKey(label, "choice"), new Set(choices.map((c) => c.key)));
    set([...choices, { key, label }]);
    setDraft("");
  };
  const move = (i: number, by: number) => {
    const next = [...choices];
    const [item] = next.splice(i, 1);
    next.splice(i + by, 0, item!);
    set(next);
  };

  return (
    <div className="grid gap-2">
      {field.kind === "status" && (
        <p className="text-muted-foreground text-xs">
          Order matters: first is the start of the lifecycle.
        </p>
      )}
      {choices.map((choice, i) => {
        const saved = savedKeys.has(choice.key);
        return (
          <div key={i} className="flex items-center gap-2">
            <Input
              value={choice.label}
              aria-label="Choice label"
              onChange={(e) => {
                const label = e.target.value;
                const key = saved
                  ? choice.key
                  : uniqueKey(
                      toKey(label, "choice"),
                      new Set(choices.filter((_, j) => j !== i).map((c) => c.key)),
                    );
                set(choices.map((c, j) => (j === i ? { ...c, label, key } : c)));
              }}
            />
            <code
              className="text-muted-foreground w-32 shrink-0 truncate text-xs"
              title={choice.key}
            >
              {choice.key}
            </code>
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={i === 0}
              onClick={() => move(i, -1)}
              aria-label="Move up"
            >
              <ArrowUp />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={i === choices.length - 1}
              onClick={() => move(i, 1)}
              aria-label="Move down"
            >
              <ArrowDown />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={() => set(choices.filter((_, j) => j !== i))}
              aria-label="Remove choice"
            >
              <X />
            </Button>
          </div>
        );
      })}
      <div className="flex gap-2">
        <Input
          value={draft}
          placeholder="New choice"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
        />
        <Button variant="outline" onClick={add} disabled={!draft.trim()}>
          Add
        </Button>
      </div>
    </div>
  );
}

export function ChoiceChips({ field, keys }: { field: ChoiceField; keys: string[] }) {
  return (
    <span className="flex flex-wrap gap-1">
      {keys.map((key) => {
        const known = field.options.choices.some((c) => c.key === key);
        return (
          <Badge key={key} variant={known ? "secondary" : "destructive"}>
            {choiceLabel(field, key)}
          </Badge>
        );
      })}
    </span>
  );
}

export function ChoiceCell<K extends ChoiceKind>(props: CellProps<K>) {
  const field = props.field as ChoiceField;
  const value = props.value;
  if (value == null) return null;
  if (typeof value !== "string" && !Array.isArray(value)) return <RawValue value={value} />;
  return <ChoiceChips field={field} keys={asStringArray(value)} />;
}

/** Toggle chips: one choice (select, status) or several (multiSelect). */
export function ChoiceToggles<K extends ChoiceKind>({
  id,
  value,
  onChange,
  multiple,
  ...props
}: WidgetProps<K> & { multiple: boolean }) {
  const field = props.field as ChoiceField;
  const selected = asStringArray(value);
  const choices = field.options.choices;
  const unknown = selected.filter((k) => !choices.some((c) => c.key === k));
  const toggle = (key: string) => {
    if (multiple) {
      const next = selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key];
      onChange(next.length ? next : null);
    } else {
      onChange(selected.includes(key) ? null : key);
    }
  };
  return (
    <div id={id} className="flex flex-wrap gap-1" role="group">
      {choices.length === 0 && (
        <span className="text-muted-foreground text-xs">No choices defined.</span>
      )}
      {choices.map((c) => {
        const on = selected.includes(c.key);
        return (
          <Button
            key={c.key}
            size="sm"
            variant={on ? "default" : "outline"}
            aria-pressed={on}
            className={cn(!on && "text-muted-foreground")}
            onClick={() => toggle(c.key)}
          >
            {c.label}
          </Button>
        );
      })}
      {unknown.map((k) => (
        <Button
          key={k}
          size="sm"
          variant="destructive"
          onClick={() => toggle(k)}
          title="Not a choice of this field"
        >
          {k} <X />
        </Button>
      ))}
    </div>
  );
}
