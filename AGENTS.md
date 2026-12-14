# Agent notes

Start with [docs/index.md](docs/index.md): it covers the project, its rules and the docs to read.

## Git and deployment

- This is a greenfield project with a single user (the owner). Commit and push straight to `main`; don't make feature branches or pull requests.
- Production (`https://scrapbook.akucz.com`, Dokploy) rebuilds and deploys on every commit pushed to `main`. Pushing to `main` is deploying, so only push code that passes `pnpm check` and `vp test run`.
