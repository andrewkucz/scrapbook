import { Badge } from "@scrapbook/ui/components/badge";
import { Button, buttonVariants } from "@scrapbook/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@scrapbook/ui/components/dialog";
import { cn } from "@scrapbook/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { ArrowRight, BookOpen, CircleHelp, Lightbulb } from "lucide-react";
import { type ReactNode, useState } from "react";

import { HELP, type HelpId, type HelpTopic, STAGES } from "@/lib/help";

/** A topic's body: what it is, a worked example, how it connects and related terms. */
export function HelpBody({
  topic,
  onRelated,
}: {
  topic: HelpTopic;
  /** Called with a related topic; without it, related topics link to the guide. */
  onRelated?: (id: HelpId) => void;
}) {
  const stage = STAGES.find((s) => s.id === topic.stage);
  return (
    <div className="grid gap-3 text-sm">
      <p>{topic.what}</p>

      <div className="bg-muted/50 grid gap-2 border p-3">
        <p className="flex items-center gap-1.5 font-medium">
          <Lightbulb className="size-4 text-amber-500" />
          Example: {topic.example.title}
        </p>
        <ol className="text-muted-foreground grid list-decimal gap-1 pl-5">
          {topic.example.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </div>

      {topic.connects && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {topic.connects.from && (
            <>
              <span className="text-muted-foreground">{topic.connects.from}</span>
              <ArrowRight className="text-muted-foreground size-3.5" />
            </>
          )}
          <Badge variant="secondary">{topic.title}</Badge>
          {topic.connects.to && (
            <>
              <ArrowRight className="text-muted-foreground size-3.5" />
              <span className="text-muted-foreground">{topic.connects.to}</span>
            </>
          )}
        </div>
      )}

      <dl className="text-muted-foreground grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        {stage && (
          <>
            <dt>Stage</dt>
            <dd>{stage.label}</dd>
          </>
        )}
        {topic.apiName && (
          <>
            <dt>In the API</dt>
            <dd>
              <code>{topic.apiName}</code>
            </dd>
          </>
        )}
      </dl>

      {topic.related.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">Related:</span>
          {topic.related.map((id) =>
            onRelated ? (
              <Button key={id} size="xs" variant="outline" onClick={() => onRelated(id)}>
                {HELP[id].title}
              </Button>
            ) : (
              <a
                key={id}
                href={`#${id}`}
                className={buttonVariants({ size: "xs", variant: "outline" })}
              >
                {HELP[id].title}
              </a>
            ),
          )}
        </div>
      )}
    </div>
  );
}

/** A dialog about one topic; related topics open in place. */
function HelpDialogContent({ initial }: { initial: HelpId }) {
  const [id, setId] = useState(initial);
  const topic = HELP[id];
  return (
    <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle className="text-base">{topic.title}</DialogTitle>
        <DialogDescription className="text-sm">{topic.tagline}</DialogDescription>
      </DialogHeader>
      <HelpBody topic={topic} onRelated={setId} />
      <div className="flex flex-wrap justify-between gap-2 border-t pt-3">
        <Link to="/help" hash={id} className={buttonVariants({ size: "sm", variant: "ghost" })}>
          <BookOpen /> Open the guide
        </Link>
        {topic.page && (
          <Link to={topic.page} className={buttonVariants({ size: "sm", variant: "outline" })}>
            Go to {topic.title}
          </Link>
        )}
      </div>
    </DialogContent>
  );
}

/** The "?" button: opens the topic's help. `label` shows text next to the icon on wide screens. */
export function HelpButton({
  topic,
  label,
  className,
}: {
  topic: HelpId;
  label?: string;
  className?: string;
}) {
  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button
            variant="ghost"
            size={label ? "sm" : "icon-sm"}
            className={cn("text-muted-foreground", className)}
            aria-label={`About ${HELP[topic].title}`}
          />
        }
      >
        <CircleHelp />
        {label && <span className="hidden sm:inline">{label}</span>}
      </DialogTrigger>
      <HelpDialogContent key={topic} initial={topic} />
    </Dialog>
  );
}

/** An inline term with a dotted underline that opens its help. */
export function Term({ id, children }: { id: HelpId; children?: ReactNode }) {
  return (
    <Dialog>
      <DialogTrigger
        render={
          <button
            type="button"
            className="cursor-help underline decoration-dotted underline-offset-3"
          />
        }
      >
        {children ?? HELP[id].title.toLowerCase()}
      </DialogTrigger>
      <HelpDialogContent initial={id} />
    </Dialog>
  );
}
