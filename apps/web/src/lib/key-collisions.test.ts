import { describe, expect, it } from "vite-plus/test";

import { traitKeyCollisions } from "./key-collisions";

const field = (key: string, name = key) => ({ key, name });

describe("traitKeyCollisions", () => {
  it("is empty when keys are distinct", () => {
    expect(
      traitKeyCollisions(
        [
          { name: "One", fields: [field("a")] },
          { name: "Two", fields: [field("b")] },
        ],
        [field("c")],
      ),
    ).toEqual([]);
  });

  it("names the traits that share a key", () => {
    expect(
      traitKeyCollisions(
        [
          { name: "One", fields: [field("shared"), field("a")] },
          { name: "Two", fields: [field("shared")] },
          { name: "Three", fields: [field("x")] },
        ],
        [],
      ),
    ).toEqual(['Traits "One" and "Two" both have a field with key "shared".']);
  });

  it("lists three or more traits", () => {
    const traits = ["A", "B", "C"].map((name) => ({ name, fields: [field("k")] }));
    expect(traitKeyCollisions(traits, [])).toEqual([
      'Traits "A", "B" and "C" all have a field with key "k".',
    ]);
  });

  it("flags the type's own fields that reuse a trait's key", () => {
    expect(
      traitKeyCollisions([{ name: "One", fields: [field("shared")] }], [field("shared", "Again")]),
    ).toEqual(['Field "Again" has key "shared", which trait "One" also has.']);
  });
});
