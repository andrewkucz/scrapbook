import type { OutdatedTrait, TraitChange } from "@scrapbook/contract";
import type { FieldDef } from "@scrapbook/fields/defs";
import { describe, expect, it } from "vite-plus/test";

import {
  defaultSelected,
  olderVersionLabel,
  outdatedByTrait,
  propText,
  summarizeOptions,
} from "./trait-diffs";

const change = (id: string, kind: TraitChange["change"]): TraitChange => ({
  id,
  change: kind,
  fieldKey: id,
  props: [],
  before: null,
  after: null,
  warning: null,
});

describe("defaultSelected", () => {
  it("selects everything but removes", () => {
    const changes = [
      change("a", "add"),
      change("b", "update"),
      change("c", "adopt"),
      change("d", "remove"),
    ];
    expect(defaultSelected(changes)).toEqual(["a", "b", "c"]);
  });
});

describe("summarizeOptions", () => {
  it("lists choices by label and skips empty values", () => {
    expect(
      summarizeOptions({
        choices: [
          { key: "lo", label: "Low" },
          { key: "hi", label: "High" },
        ],
      }),
    ).toBe("choices: Low, High");
    expect(summarizeOptions({ unit: "kg", integer: true, min: undefined })).toBe(
      "unit: kg · integer: yes",
    );
    expect(summarizeOptions({})).toBe("none");
    expect(summarizeOptions({ choices: [] })).toBe("none");
  });
});

describe("propText", () => {
  const field: FieldDef = {
    id: "f1",
    key: "level",
    name: "Level",
    kind: "select",
    options: { choices: [{ key: "a", label: "A" }] },
    required: true,
  };
  it("formats each property", () => {
    expect(propText(field, "kind")).toBe("Select");
    expect(propText(field, "options")).toBe("choices: A");
    expect(propText(field, "required")).toBe("yes");
    expect(propText({ ...field, required: undefined }, "required")).toBe("no");
    expect(propText(field, "description")).toBe("none");
    expect(propText(field, "key")).toBe("level");
    expect(propText(null, "name")).toBe("none");
  });
});

describe("outdatedByTrait", () => {
  it("groups rows and labels the count", () => {
    const row = (traitId: string, typeId: string): OutdatedTrait => ({
      traitId,
      typeId,
      traitName: "T",
      typeName: "X",
      copiedVersion: 1,
      version: 2,
    });
    const grouped = outdatedByTrait([row("t1", "a"), row("t2", "a"), row("t1", "b")]);
    expect(grouped.get("t1")?.map((r) => r.typeId)).toEqual(["a", "b"]);
    expect(grouped.get("t2")).toHaveLength(1);
    expect(olderVersionLabel(1)).toBe("1 type uses an older version");
    expect(olderVersionLabel(3)).toBe("3 types use an older version");
  });
});
