import { Button } from "@scrapbook/ui/components/button";

/** "1–50 of 120" with Previous / Next. `page` is zero-based. */
export function Pager({
  page,
  pageSize,
  total,
  onPage,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const from = total === 0 ? 0 : page * pageSize + 1;
  const to = Math.min(total, (page + 1) * pageSize);
  const lastPage = Math.max(0, Math.ceil(total / pageSize) - 1);
  // E.g. the last page emptied because its records were fixed or deleted.
  const pastEnd = total > 0 && page > lastPage;
  return (
    <div className="flex items-center justify-between text-sm">
      <span className="text-muted-foreground">
        {pastEnd ? `Past the last page; ${total} in all` : `${from}–${to} of ${total}`}
      </span>
      <span className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={page === 0}
          onClick={() => onPage(Math.min(page - 1, lastPage))}
        >
          Previous
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={page >= lastPage}
          onClick={() => onPage(page + 1)}
        >
          Next
        </Button>
      </span>
    </div>
  );
}
