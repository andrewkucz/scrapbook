import { getCookie } from "@better-auth/expo/client";
import * as SecureStore from "expo-secure-store";

/** Where Better Auth's Expo client keeps the session cookie (see lib/auth-client.ts). */
const COOKIE_KEY = "scrapbook_cookie";

/**
 * The share extension (expo-sharing) opens the app with `scrapbook://expo-sharing`. Land on the
 * inbox, or on sign-in while signed out (the share stays queued until then);
 * `useShareReceiver` captures the share and opens its item.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    if (new URL(path, "scrapbook://").hostname === "expo-sharing") {
      // Unexpired session cookie = signed in (a guarded route would otherwise refuse to open).
      return getCookie(SecureStore.getItem(COOKIE_KEY)) ? "/inbox" : "/sign-in";
    }
  } catch {
    // Not a URL we handle specially.
  }
  return path;
}
