import type { SiteConnection } from "@scrapbook/contract";

type Tone = "default" | "secondary" | "destructive" | "outline";

/** A Scrape Weaver login's status, as a word and a badge tone. */
export function connectionStatus(status: SiteConnection["status"]): { label: string; tone: Tone } {
  switch (status) {
    case "ready":
      return { label: "signed in", tone: "default" };
    case "signed_out":
      return { label: "signed out", tone: "outline" };
    case "expired":
      return { label: "expired", tone: "secondary" };
    case "needs_reauth":
      return { label: "needs sign-in", tone: "secondary" };
    case "error":
      return { label: "failing", tone: "destructive" };
  }
}
