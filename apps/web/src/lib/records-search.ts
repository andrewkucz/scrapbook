/** URL search params of a type's records page, and the `records.list` input they map to. */
export type RecordsSearch = {
  q?: string;
  sort?: string;
  dir?: "asc" | "desc";
  page?: number;
  fixing?: boolean;
};

export const PAGE_SIZE = 50;

/** A zero-based page number from the URL; page 0 is left out of the URL. */
export function parsePage(value: unknown): number | undefined {
  const page = Number(value);
  return Number.isInteger(page) && page > 0 ? page : undefined;
}

export function parseRecordsSearch(s: Record<string, unknown>): RecordsSearch {
  return {
    q: typeof s.q === "string" && s.q ? s.q : undefined,
    sort: typeof s.sort === "string" && s.sort ? s.sort : undefined,
    dir: s.dir === "asc" || s.dir === "desc" ? s.dir : undefined,
    page: parsePage(s.page),
    fixing: s.fixing === true || s.fixing === "true" ? true : undefined,
  };
}

export function recordsListInput(typeId: string, s: RecordsSearch) {
  return {
    typeId,
    search: s.q,
    sort: s.sort ?? "_updatedAt",
    dir: s.dir ?? "desc",
    needsFixing: s.fixing,
    limit: PAGE_SIZE,
    offset: (s.page ?? 0) * PAGE_SIZE,
  };
}
