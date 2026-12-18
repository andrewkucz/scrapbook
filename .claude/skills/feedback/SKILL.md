---
name: feedback
description: Work through in-app feedback, the notes filed from the web app's feedback button as GitHub issues labelled `in-app-feedback`. Use when asked to list, pick up, take, fix or implement feedback (by issue number, "the oldest N", or all of it).
---

# In-app feedback

The web app's feedback button (bottom-right) files GitHub issues on `andrewkucz/scrapbook` with the label `in-app-feedback` ([ADR 0031](../../../docs/decisions/0031-in-app-feedback.md)). Each issue is a note from the owner, written on a page of the app, plus where it was written.

## Find the items

```sh
# Open feedback, oldest first
gh issue list --label in-app-feedback --state open --json number,title,createdAt \
  --jq 'sort_by(.createdAt) | .[] | "#\(.number)  \(.title)"'

# One item, with its comments
gh issue view 12 --comments
```

When asked for "the next N" or "the oldest N", take them oldest first. If the user names numbers, take exactly those.

## Read an issue

The body is the note, then a table and a folded **Full context** JSON block:

- **Page**: the URL path the note was written on.
- **Route**: the TanStack Router route id. It maps to a file under `apps/web/src/routes/`: `/_auth/types/library` is `_auth/types/library.tsx`; an id ending in `/` is that folder's `index.tsx`; a layout is `route.tsx` (e.g. `/_auth` is `_auth/route.tsx`). If the exact file isn't there, list the folder.
- **Element** (only if one was picked): its tag and visible text or `aria-label`. Search for that text to find the line; it's usually the fastest way in.
- **Components**: React components from the route's component down to the element, nearest last. The ones before shadcn primitives (`Card`, `Button`…) are this app's own components; find them with `grep -rn "function Name"`.
- **Slots**: shadcn `data-slot` names around the element (`card › card-footer › button`).
- **Full context**: also has the route params, query string, window size and a short HTML snippet.

The note may be terse. Read the page's code before deciding what it means. If it's still ambiguous, ask the user rather than guess, or comment on the issue with the question (`gh issue comment 12 --body "..."`).

## Do the work

Follow [AGENTS.md](../../../AGENTS.md) and [docs/index.md](../../../docs/index.md) as for any change (its hard rules still apply: no domain words in code, one API surface, and so on).

1. Make the change. Add or update tests where the change has logic.
2. For anything visual, check it in the browser.
3. Run `pnpm check` and `vp test run` from the repo root.
4. Commit each item separately on `main`, with `Fixes #12` on its own line in the message. GitHub closes the issue when the commit reaches `main`.
5. Push when the work is meant to ship (pushing to `main` deploys).

If an item shouldn't be done (a duplicate, already fixed, or the user decides against it), close it with a reason:

```sh
gh issue close 12 --reason "not planned" --comment "Already fixed in abc1234."
```

Finish with a short report per item: what changed, the commit, and anything left open.
