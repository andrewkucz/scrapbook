import { expoClient } from "@better-auth/expo/client";
import { createAuthClient } from "better-auth/react";
import * as SecureStore from "expo-secure-store";

import { ENV } from "@/src/env";

/** Must match `scheme` in app.json and the server's trustedOrigins (`scrapbook://`). */
const SCHEME = "scrapbook";

export const authClient = createAuthClient({
  baseURL: ENV.EXPO_PUBLIC_API_URL,
  plugins: [
    expoClient({
      scheme: SCHEME,
      // Keys become `scrapbook_cookie` / `scrapbook_session_data`. The client also replaces
      // colons in cookie names, which expo-secure-store rejects in keys.
      storagePrefix: SCHEME,
      storage: SecureStore,
    }),
  ],
});
