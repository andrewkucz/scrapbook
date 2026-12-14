import { describe, expect, it } from "vite-plus/test";

import { parseList } from "./workspace-settings";

describe("parseList", () => {
  it("splits on commas and newlines, trims and de-duplicates", () => {
    expect(parseList(" save, links\nsave\n\n*@a.example ")).toEqual([
      "save",
      "links",
      "*@a.example",
    ]);
    expect(parseList("")).toEqual([]);
  });
});
