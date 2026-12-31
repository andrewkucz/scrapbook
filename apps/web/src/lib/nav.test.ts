import { describe, expect, it } from "vite-plus/test";

import { HELP } from "./help";
import { GUIDE, NAV, locate, navPath } from "./nav";

function where(pathname: string) {
  const hit = locate(pathname);
  return hit && { section: hit.section.label, tab: hit.tab?.label ?? null, group: hit.group };
}

describe("locate", () => {
  it("finds a plain section", () => {
    expect(where("/inbox")).toEqual({ section: "Inbox", tab: null, group: null });
    expect(where("/inbox/abc")).toEqual({ section: "Inbox", tab: null, group: null });
  });

  it("prefers the longest prefix", () => {
    expect(where("/decisions")?.tab).toBe("History");
    expect(where("/decisions/evals/1")?.tab).toBe("Accuracy");
    expect(where("/types/library")?.tab).toBe("Library");
    expect(where("/types/123/edit")?.tab).toBe("Types");
  });

  it("puts pages under another URL in their tab", () => {
    expect(where("/records/1")).toEqual({ section: "Types", tab: "Types", group: "Data" });
    expect(where("/settings/export")).toEqual({
      section: "Import & export",
      tab: "Backup",
      group: "Flow",
    });
    expect(where("/settings/workspace")?.section).toBe("Settings");
  });

  it("doesn't match a prefix that isn't a path segment", () => {
    expect(where("/routesx")).toBeNull();
  });

  it("knows the guide", () => {
    expect(where("/help")?.section).toBe(GUIDE.label);
  });
});

describe("navPath", () => {
  it("puts a list's pages under Lists, and leaves the rest alone", () => {
    const lists = new Set(["1"]);
    expect(navPath("/types/1", lists)).toBe("/lists/1");
    expect(navPath("/types/1/edit", lists)).toBe("/lists/1/edit");
    expect(where(navPath("/types/1/edit", lists))?.section).toBe("Lists");
    for (const path of ["/types", "/types/2", "/types/library", "/records/1"]) {
      expect(navPath(path, lists)).toBe(path);
    }
  });
});

describe("NAV", () => {
  it("gives every page a help topic", () => {
    for (const section of NAV.flatMap((g) => g.sections)) {
      expect(HELP[section.help]).toBeDefined();
      for (const tab of section.tabs ?? []) expect(HELP[tab.help]).toBeDefined();
    }
  });

  it("lists each URL once", () => {
    const urls = NAV.flatMap((g) => g.sections).flatMap((s) =>
      s.tabs?.length ? s.tabs.map((t) => t.to) : [s.to],
    );
    expect(new Set(urls).size).toBe(urls.length);
  });
});

describe("HELP", () => {
  it("has an example with steps and only known related topics", () => {
    for (const topic of Object.values(HELP)) {
      expect(topic.example.steps.length).toBeGreaterThan(0);
      for (const id of topic.related) expect(HELP[id]).toBeDefined();
    }
  });
});
