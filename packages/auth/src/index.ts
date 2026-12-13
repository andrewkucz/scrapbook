import { apiKey } from "@better-auth/api-key";
import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { expo } from "@better-auth/expo";
import type { Database } from "@scrapbook/db";
import * as schema from "@scrapbook/db/schema/auth";
import { betterAuth } from "better-auth";
import { tanstackStartCookies } from "better-auth/tanstack-start";

export type AuthConfig = {
  BETTER_AUTH_URL: string;
  BETTER_AUTH_SECRET: string;
};

/** Header scripts send their API key in (`curl -H "x-api-key: sb_…"`). */
export const API_KEY_HEADER = "x-api-key";

export function createAuth(env: AuthConfig, database: Database) {
  return betterAuth({
    appName: "scrapbook",
    database: drizzleAdapter(database, {
      provider: "pg",
      schema,
    }),
    trustedOrigins: [env.BETTER_AUTH_URL, "scrapbook://", "exp://", "http://localhost:8081"],
    emailAndPassword: { enabled: true },
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    plugins: [
      expo(),
      apiKey({
        apiKeyHeaders: API_KEY_HEADER,
        defaultPrefix: "sb_",
        // A valid key yields a normal session, so every procedure sees the same context.
        enableSessionForAPIKeys: true,
        rateLimit: { enabled: false },
      }),
      // Must stay last (ADR 0012).
      tanstackStartCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
export type Session = Auth["$Infer"]["Session"];
