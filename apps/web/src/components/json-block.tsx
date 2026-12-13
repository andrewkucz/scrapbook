import { cn } from "@scrapbook/ui/lib/utils";

/** Pretty-printed JSON in a scrollable monospace block. */
export function JsonBlock({
  value,
  empty = "—",
  className,
}: {
  value: unknown;
  empty?: string;
  className?: string;
}) {
  if (value === null || value === undefined) {
    return <p className="text-muted-foreground text-xs">{empty}</p>;
  }
  return (
    <pre
      className={cn(
        "bg-muted max-h-96 overflow-auto p-2 font-mono text-xs whitespace-pre-wrap break-all",
        className,
      )}
    >
      {typeof value === "string" ? value : JSON.stringify(value, null, 2)}
    </pre>
  );
}
