import { buttonVariants } from "@scrapbook/ui/components/button";
import { Link, createFileRoute } from "@tanstack/react-router";
import { Inbox, Shapes, Workflow } from "lucide-react";

import { redirectIfSignedIn } from "@/lib/auth-redirect";

export const Route = createFileRoute("/_public/")({
  beforeLoad: ({ context }) => redirectIfSignedIn(context.queryClient),
  component: Landing,
});

const FEATURES = [
  {
    icon: Inbox,
    title: "Capture anything",
    body: "Share links, forward email or post to the API. Everything lands in one inbox, sorted for you.",
  },
  {
    icon: Shapes,
    title: "Shape it your way",
    body: "Define your own types and fields, then see records as tables, boards, calendars or maps.",
  },
  {
    icon: Workflow,
    title: "Send it onward",
    body: "Send records to the apps you already use, fill in details with lookups, and get digests of what matters.",
  },
];

function Landing() {
  return (
    <div className="mx-auto w-full max-w-5xl px-4">
      <section className="grid gap-6 py-20 text-center sm:py-28">
        <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
          One place for everything you save
        </h1>
        <p className="text-muted-foreground mx-auto max-w-xl text-lg text-pretty">
          scrapbook is a private, self-hosted hub for the things you collect, and the place they
          flow out to everything else.
        </p>
        <div className="flex justify-center gap-3">
          <Link to="/login" className={buttonVariants({ size: "lg" })}>
            Sign in
          </Link>
          <Link to="/signup" className={buttonVariants({ variant: "outline", size: "lg" })}>
            Create account
          </Link>
        </div>
        <p className="text-muted-foreground text-xs">Sign-up is by invitation.</p>
      </section>
      <section className="grid gap-4 pb-20 sm:grid-cols-3">
        {FEATURES.map(({ icon: Icon, title, body }) => (
          <div key={title} className="grid gap-2 border p-5">
            <Icon className="text-muted-foreground size-5" />
            <h2 className="font-medium">{title}</h2>
            <p className="text-muted-foreground text-sm">{body}</p>
          </div>
        ))}
      </section>
    </div>
  );
}
