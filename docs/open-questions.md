# Open questions

Answered questions move into an ADR and are deleted here.

- **ScrapeLoom package.** Where does ScrapeLoom live (npm package, git dependency or source in this repo)? Needed in Phase 3 for signals.
- **Production URLs.** Domain for the Dokploy deployment (sets `BETTER_AUTH_URL` and the mobile `EXPO_PUBLIC_API_URL`).
- **iOS bundle identifier and signing.** The app currently uses a placeholder bundle id; a real one (and an Apple team) is needed before running on a device or adding the share extension.
- **Sign-up policy.** Email/password sign-up is open. Should it close after the first user (single-user hub), or stay open for a future second user?
