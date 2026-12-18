# Agent notes

Start with [docs/index.md](docs/index.md): it covers the project, its rules and the docs to read.

## In-app feedback

Notes filed from the app's feedback button are GitHub issues labelled `in-app-feedback`. To work on them, follow [.claude/skills/feedback/SKILL.md](.claude/skills/feedback/SKILL.md).

## Git and deployment

- This is a greenfield project with a single user (the owner). Commit and push straight to `main`; don't make feature branches or pull requests.
- Production (`https://scrapbook.akucz.com`, Dokploy) rebuilds and deploys on every commit pushed to `main`. Pushing to `main` is deploying, so only push code that passes `pnpm check` and `vp test run`.
- Deploying needs no approval. When the intent is to ship a change, push it. Otherwise, let commits stack up on local `main` and push once, when ready to deploy.
