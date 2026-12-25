import { Button, buttonVariants } from "@scrapbook/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@scrapbook/ui/components/card";
import { cn } from "@scrapbook/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CircleCheck, CircleDashed, X } from "lucide-react";
import { useEffect, useState } from "react";

import type { HelpId } from "@/lib/help";
import { orpc } from "@/utils/orpc";

import { Term } from "./help";

const DISMISSED_KEY = "scrapbook:getting-started-dismissed";

type Step = {
  done: boolean;
  title: string;
  help: HelpId;
  example: string;
  to: string;
  action: string;
};

function readDismissed(): boolean {
  try {
    return localStorage.getItem(DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * The four steps that make a workspace useful, ticked off from its data. Shown on Home until
 * every step is done or it's dismissed (per browser).
 */
export function GettingStarted() {
  const types = useQuery(orpc.types.list.queryOptions());
  const routes = useQuery(orpc.routes.list.queryOptions());
  const connectors = useQuery(orpc.connectors.list.queryOptions());
  const stats = useQuery(orpc.inbox.stats.queryOptions());
  const [dismissed, setDismissed] = useState(true);
  useEffect(() => setDismissed(readDismissed()), []);

  if (!types.data || !routes.data || !connectors.data || !stats.data || dismissed) return null;

  const captured =
    Object.values(stats.data.open).some((n) => n > 0) ||
    Object.values(stats.data.decided).some((n) => n > 0) ||
    types.data.some((t) => t.recordCount > 0);

  const steps: Step[] = [
    {
      done: types.data.length > 0,
      title: "Make a type for something you keep",
      help: "type",
      example: "Restaurant: name, cuisine, place, status (want to go / been).",
      to: "/types/library",
      action: "Pick from the library",
    },
    {
      done: routes.data.length > 0,
      title: "Add categories for the inbox",
      help: "category",
      example: "Recipe → send to Recitree; Media › Movie → a Movie record.",
      to: "/routes",
      action: "Add categories",
    },
    {
      done: captured,
      title: "Capture your first link",
      help: "inbox",
      example: "Paste an IMDb or Google Maps link, or share one from the iOS app.",
      to: "/inbox",
      action: "Open the inbox",
    },
    {
      done: connectors.data.length > 0,
      title: "Connect an app to send things to",
      help: "app",
      example: "Recitree's OpenAPI spec, or an n8n webhook for everything else.",
      to: "/connectors/new",
      action: "Add an app",
    },
  ];
  if (steps.every((s) => s.done)) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISSED_KEY, "1");
    } catch {
      // Private mode: it comes back next visit, which is fine.
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <div className="grid gap-1">
          <CardTitle>Getting started</CardTitle>
          <p className="text-muted-foreground text-sm">
            {steps.filter((s) => s.done).length} of {steps.length} done.{" "}
            <Link to="/help" className="underline underline-offset-3">
              How it all fits together
            </Link>
          </p>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Hide getting started" onClick={dismiss}>
          <X />
        </Button>
      </CardHeader>
      <CardContent>
        <ol className="grid gap-3 sm:grid-cols-2">
          {steps.map((s) => (
            <li key={s.title} className="flex gap-2">
              {s.done ? (
                <CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" />
              ) : (
                <CircleDashed className="text-muted-foreground mt-0.5 size-4 shrink-0" />
              )}
              <div className="grid min-w-0 gap-1 text-sm">
                <span className={cn("font-medium", s.done && "text-muted-foreground line-through")}>
                  {s.title}
                </span>
                <span className="text-muted-foreground text-xs">
                  e.g. {s.example} <Term id={s.help}>What's this?</Term>
                </span>
                {!s.done && (
                  <Link
                    to={s.to}
                    className={cn(buttonVariants({ size: "xs", variant: "outline" }), "w-fit")}
                  >
                    {s.action}
                  </Link>
                )}
              </div>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}
