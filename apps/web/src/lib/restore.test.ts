import { describe, expect, it } from "vite-plus/test";

import { MAX_RESTORE_BYTES, restoreCounts, restoreFileProblem } from "./restore";

describe("restoreFileProblem", () => {
  it("accepts zips and json", () => {
    expect(restoreFileProblem({ name: "export.zip", size: 10 })).toBeNull();
    expect(restoreFileProblem({ name: "workspace.JSON", size: 10 })).toBeNull();
  });

  it("refuses other, empty and oversized files", () => {
    expect(restoreFileProblem({ name: "notes.csv", size: 10 })).toMatch(/isn't a .zip/);
    expect(restoreFileProblem({ name: "a.zip", size: 0 })).toMatch(/empty/);
    expect(restoreFileProblem({ name: "a.zip", size: MAX_RESTORE_BYTES + 1 })).toMatch(/limit/);
  });
});

describe("restoreCounts", () => {
  it("lists records first, singular for one, zeros left out", () => {
    expect(
      restoreCounts({ types: 2, records: 1, dashboardTiles: 3, rules: 0, destinations: 1 }),
    ).toEqual(["1 record", "3 dashboard tiles", "1 destination", "2 types"]);
  });
});
