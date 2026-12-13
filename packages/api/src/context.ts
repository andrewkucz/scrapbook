import type { Session } from "@scrapbook/auth";
import type { Database } from "@scrapbook/db";

export type Context = {
  session: Session | null;
  db: Database;
};
