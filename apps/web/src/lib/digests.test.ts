import type { Digest } from "@scrapbook/contract";
import { describe, expect, it } from "vite-plus/test";

import {
  addTileId,
  draftFromDigest,
  fieldIssues,
  formatHour,
  inputFromDraft,
  moveTileId,
  removeTileId,
  scheduleLabel,
  tilesLabel,
  toggledInput,
} from "./digests";

const ID = "6f1c2a40-8a4e-4c5b-9d7e-1f2a3b4c5d6e";
const DEST = "00000000-0000-4000-8000-00000000000d";

const digest: Digest = {
  id: ID,
  name: "Morning",
  destinationId: DEST,
  destinationName: "ntfy",
  tileIds: ["a", "b"],
  schedule: "weekly",
  hour: 7,
  weekday: 5,
  timeZone: "Europe/Berlin",
  skipEmpty: false,
  enabled: true,
  lastSentAt: null,
  lastRunId: null,
  updatedAt: "2026-12-13T08:00:00.000Z",
};

describe("schedule labels", () => {
  it("pads hours", () => {
    expect(formatHour(0)).toBe("00:00");
    expect(formatHour(8)).toBe("08:00");
    expect(formatHour(23)).toBe("23:00");
  });

  it("describes daily and weekly schedules with the zone", () => {
    expect(scheduleLabel({ schedule: "daily", hour: 8, weekday: 1, timeZone: "UTC" })).toBe(
      "Daily at 08:00 (UTC)",
    );
    expect(scheduleLabel(digest)).toBe("Fridays at 07:00 (Europe/Berlin)");
  });
});

describe("drafts", () => {
  it("defaults a new digest to daily at 08:00 in the given zone", () => {
    expect(draftFromDigest(undefined, "America/New_York")).toEqual({
      name: "",
      destinationId: "",
      tileIds: [],
      schedule: "daily",
      hour: 8,
      weekday: 1,
      timeZone: "America/New_York",
      skipEmpty: true,
      enabled: true,
    });
  });

  it("keeps an existing digest's values and zone", () => {
    const draft = draftFromDigest(digest, "UTC");
    expect(draft.timeZone).toBe("Europe/Berlin");
    expect(draft.tileIds).toEqual(["a", "b"]);
    expect(draft.skipEmpty).toBe(false);
  });

  it("trims the name and falls back to UTC", () => {
    const input = inputFromDraft({ ...draftFromDigest(undefined, " "), name: "  Weekly  " });
    expect(input.name).toBe("Weekly");
    expect(input.timeZone).toBe("UTC");
  });

  it("flips enabled and keeps everything else for the toggle", () => {
    const input = toggledInput(digest);
    expect(input).toMatchObject({ id: ID, enabled: false, weekday: 5, tileIds: ["a", "b"] });
    expect(input).not.toHaveProperty("destinationName");
  });
});

describe("tile picking", () => {
  it("adds once, removes and moves within bounds", () => {
    expect(addTileId(["a"], "b")).toEqual(["a", "b"]);
    expect(addTileId(["a"], "a")).toEqual(["a"]);
    expect(removeTileId(["a", "b"], "a")).toEqual(["b"]);
    expect(moveTileId(["a", "b", "c"], "c", -1)).toEqual(["a", "c", "b"]);
    expect(moveTileId(["a", "b", "c"], "a", 1)).toEqual(["b", "a", "c"]);
    expect(moveTileId(["a", "b"], "a", -1)).toEqual(["a", "b"]);
    expect(moveTileId(["a", "b"], "x", 1)).toEqual(["a", "b"]);
  });

  it("labels the selection; empty means all", () => {
    expect(tilesLabel([], 3)).toBe("All 3 tiles");
    expect(tilesLabel([], 1)).toBe("All 1 tile");
    expect(tilesLabel(["a"], 4)).toBe("1 of 4 tiles");
  });
});

describe("field issues", () => {
  it("keys core issues by field and input issues by path", () => {
    const error = Object.assign(new Error("Input validation failed"), {
      data: {
        issues: [
          { field: "timeZone", message: "Unknown" },
          { path: ["hour"], message: "Too big" },
          { path: ["hour"], message: "Second" },
          { message: "no field" },
        ],
      },
    });
    expect(fieldIssues(error)).toEqual({ timeZone: "Unknown", hour: "Too big" });
  });

  it("is empty without issues", () => {
    expect(fieldIssues(new Error("nope"))).toEqual({});
    expect(fieldIssues(null)).toEqual({});
  });
});
