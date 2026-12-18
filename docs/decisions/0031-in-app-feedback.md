# 0031 — In-app feedback as GitHub issues

Accepted

## Decision

- **A floating button in the signed-in layout** opens a note box (⌘⇧. / Ctrl+Shift+.). Any signed-in user can use it: the app has one user. An unsent note is kept in `localStorage`.
- **Notes become GitHub issues** on `GITHUB_FEEDBACK_REPO` (default `andrewkucz/scrapbook`) with the label `in-app-feedback`. The server files them through `POST /feedback` in the contract ([0013](0013-monorepo-orpc-expo.md)); the browser never sees the token.
- **The token is server config, not an account credential.** `GITHUB_FEEDBACK_TOKEN` is a fine-grained token with Issues read/write on that one repo, read from the environment like `OPENROUTER_API_KEY`. It belongs to the operator, not to a workspace, so it doesn't go through the accounts table and CredentialResolver. Without it the endpoint answers 412 and the widget keeps the note.
- **Context instead of screenshots.** Each issue carries the page path and query, the matched route ids (which map to files under `apps/web/src/routes/`), route params and window size. With **Pick element**, it also carries the element's tag, text, `aria-label`, CSS selector, shadcn `data-slot` chain, a class-free HTML snippet and the React component names from the route's component down to the element.
- **Component names come from React's fiber tree** (`__reactFiber$…` on the DOM node). Production keeps function names (`build.rolldownOptions.output.keepNames`); it costs about 4% more gzipped JavaScript (852 → 888 KB across all chunks).
- **Nothing identifies the user.** The repo is public, so issues carry no name, email or workspace. Element text and HTML are shortened, and the widget shows exactly what gets sent.
- **Agents work from the label.** `.claude/skills/feedback` lists issues by the label, maps the context to code, and commits with `Fixes #N`, which closes the issue when the commit lands on `main`.

## Why

- Issues are where an agent already looks: `gh` reads them, a commit closes them, and they're on the phone too. No new table or admin page.
- For a coding agent, the route file plus the element's text usually finds the exact line. A screenshot mostly helps with visual bugs, which the agent can reproduce in a browser.

## Ruled out

- **A feedback table in the app:** private and could hold screenshots, but needs its own admin page and API key handling for agents.
- **Source locations on every element (`data-src="file:line"`):** a build transform that makes every page bigger, and it points at the shadcn primitive rather than the page that uses it.
- **Screenshots:** the issues API can't attach images, and they'd be public.

## Revisit when

- There's more than one user (gate the button, or send feedback somewhere private).
- Notes about visual bugs keep needing a picture.
