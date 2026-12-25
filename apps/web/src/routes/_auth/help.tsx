import { Badge } from "@scrapbook/ui/components/badge";
import { buttonVariants } from "@scrapbook/ui/components/button";
import { Link, createFileRoute } from "@tanstack/react-router";
import { ArrowRight, Network } from "lucide-react";

import { HelpBody } from "@/components/help";
import { HELP_TOPICS, STAGES } from "@/lib/help";

export const Route = createFileRoute("/_auth/help")({
  component: GuidePage,
});

/** The four stages as a strip of cards, each listing its topics. */
function FlowStrip() {
  const stages = STAGES.filter((s) => s.id !== "setup");
  return (
    <ol className="grid gap-2 md:grid-cols-4">
      {stages.map((stage, i) => (
        <li key={stage.id} className="relative grid content-start gap-2 border p-3">
          <p className="text-sm font-medium">{stage.label}</p>
          <p className="text-muted-foreground text-xs">{stage.blurb}</p>
          <div className="flex flex-wrap gap-1">
            {HELP_TOPICS.filter((t) => t.stage === stage.id).map((t) => (
              <a key={t.id} href={`#${t.id}`}>
                <Badge variant="outline">{t.title}</Badge>
              </a>
            ))}
          </div>
          {i < stages.length - 1 && (
            <ArrowRight className="text-muted-foreground bg-background absolute top-1/2 -right-3 z-10 hidden size-4 -translate-y-1/2 md:block" />
          )}
        </li>
      ))}
    </ol>
  );
}

function GuidePage() {
  return (
    <div className="mx-auto grid w-full max-w-4xl content-start gap-6 p-4">
      <div className="grid gap-2">
        <h1 className="text-2xl font-semibold">How scrapbook works</h1>
        <p className="text-muted-foreground text-sm">
          Things come in (a shared link, an email, a CSV), get sorted into a category, are kept as
          records of your own types, and can be sent on to other apps. Every page has an{" "}
          <b>About this page</b> button at the top right with the same explanations.
        </p>
        <div>
          <Link to="/map" className={buttonVariants({ variant: "outline", size: "sm" })}>
            <Network /> See your workspace on the map
          </Link>
        </div>
      </div>

      <FlowStrip />

      <section className="grid gap-2 border p-4">
        <h2 className="font-medium">A whole flow, end to end</h2>
        <ol className="text-muted-foreground grid list-decimal gap-1 pl-5 text-sm">
          <li>
            You share an IMDb link from your phone. It's in the <a href="#inbox">inbox</a> at once.
          </li>
          <li>
            The <a href="#rule">rule</a> for imdb.com narrows it to two{" "}
            <a href="#category">categories</a>, Movie or TV show; the AI picks Movie at 88%.
          </li>
          <li>
            The Movie category creates a <a href="#record">record</a> of your Movie{" "}
            <a href="#type">type</a> with status &ldquo;want&rdquo;.
          </li>
          <li>
            A TMDB <a href="#lookup">lookup</a> fills in the poster, year and director.
          </li>
          <li>
            Weeks later you mark it watched. A <a href="#trigger">trigger</a> sends it through an
            n8n <a href="#destination">destination</a>, which logs it to your diary.
          </li>
          <li>
            Sunday's <a href="#digest">digest</a> lists what you watched this week.
          </li>
        </ol>
      </section>

      {STAGES.map((stage) => (
        <section key={stage.id} className="grid gap-3">
          <div>
            <h2 className="text-lg font-semibold">{stage.label}</h2>
            <p className="text-muted-foreground text-sm">{stage.blurb}</p>
          </div>
          {HELP_TOPICS.filter((t) => t.stage === stage.id).map((topic) => (
            <article key={topic.id} id={topic.id} className="grid scroll-mt-16 gap-2 border p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <h3 className="font-medium">{topic.title}</h3>
                  <p className="text-muted-foreground text-sm">{topic.tagline}</p>
                </div>
                {topic.page && (
                  <Link to={topic.page} className="text-xs underline underline-offset-3">
                    Open
                  </Link>
                )}
              </div>
              <HelpBody topic={topic} />
            </article>
          ))}
        </section>
      ))}
    </div>
  );
}
