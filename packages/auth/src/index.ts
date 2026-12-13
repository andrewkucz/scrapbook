import { apiKey } from "@better-auth/api-key";
import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { expo } from "@better-auth/expo";
import type { Database } from "@scrapbook/db";
import * as schema from "@scrapbook/db/schema/auth";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { tanstackStartCookies } from "better-auth/tanstack-start";

export type AuthConfig = {
  BETTER_AUTH_URL: string;
  BETTER_AUTH_SECRET: string;
  /**
   * Who may sign up: comma-separated emails or `*@domain` patterns. Empty = nobody
   * (existing users can still sign in).
   */
  SIGNUP_ALLOWED_EMAILS?: string;
};

/** Parses `SIGNUP_ALLOWED_EMAILS` into a predicate. */
export function signupAllowlist(raw: string | undefined): (email: string) => boolean {
  const entries = (raw ?? "")
    .split(/[\s,]+/)
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return (email) => {
    const e = email.trim().toLowerCase();
    return entries.some((entry) =>
      entry.startsWith("*@") ? e.endsWith(entry.slice(1)) : e === entry,
    );
  };
}

/** Header scripts send their API key in (`curl -H "x-api-key: sb_…"`). */
export const API_KEY_HEADER = "x-api-key";

export function createAuth(env: AuthConfig, database: Database) {
  const canSignUp = signupAllowlist(env.SIGNUP_ALLOWED_EMAILS);
  return betterAuth({
    appName: "scrapbook",
    database: drizzleAdapter(database, {
      provider: "pg",
      schema,
    }),
    trustedOrigins: [env.BETTER_AUTH_URL, "scrapbook://", "exp://", "http://localhost:8081"],
    emailAndPassword: { enabled: true },
    databaseHooks: {
      user: {
        create: {
          // Every sign-up path (email now, OAuth later) creates a user here.
          before: async (user) => {
            if (!canSignUp(user.email)) {
              throw new APIError("FORBIDDEN", { message: "Sign-up is not open for this email" });
            }
          },
        },
      },
    },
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
