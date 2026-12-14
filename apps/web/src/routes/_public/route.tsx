import { buttonVariants } from "@scrapbook/ui/components/button";
import { Link, Outlet, createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_public")({
  component: PublicLayout,
});

/** Signed-out pages: the landing page, sign-in and sign-up. */
function PublicLayout() {
  return (
    <div className="flex min-h-svh flex-col">
      <header className="border-b">
        <div className="mx-auto flex h-14 w-full max-w-5xl items-center justify-between px-4">
          <Link to="/" className="font-semibold tracking-tight">
            scrapbook
          </Link>
          <nav className="flex items-center gap-2">
            <Link to="/login" className={buttonVariants({ variant: "ghost", size: "sm" })}>
              Sign in
            </Link>
            <Link to="/signup" className={buttonVariants({ size: "sm" })}>
              Create account
            </Link>
          </nav>
        </div>
      </header>
      <main className="flex-1">
        <Outlet />
      </main>
      <footer className="text-muted-foreground border-t">
        <div className="mx-auto flex h-12 w-full max-w-5xl items-center justify-between px-4 text-xs">
          <span>scrapbook · self-hosted</span>
          <a href="/api/v1/docs" className="hover:text-foreground">
            API reference
          </a>
        </div>
      </footer>
    </div>
  );
}
