import { createAuth } from "@scrapbook/auth";
import { createDb } from "@scrapbook/db";

import { ENV } from "./env.server";

export const db = createDb(ENV);
export const auth = createAuth(ENV, db);
