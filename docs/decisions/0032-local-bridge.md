# 0032 — The bridge: a local browser the hub drives

Superseded by [0038](0038-scrape-weaver.md): the bridge is Scrape Weaver's now.

## Decision

- **The bridge is a small Node app on the owner's computer** (`apps/bridge`) that runs **Playwright Chromium** (pinned at 1.63.0). It's called the bridge because "agent" already means MCP clients ([0022](0022-agent-access-mcp.md)).
- **It's published to npm as `scrapbridge`** (`@scrapbook` is taken), so it runs without a checkout, on Node 22 or later: `npx scrapbridge@latest --hub <url>` the first time (it asks for the token, keeps hub and token in `~/.scrapbook-bridge/config.json`, mode 600, and downloads Chromium into Playwright's shared cache), then `npx scrapbridge@latest`. `pnpm dlx` and `vpx` work the same way. `pair` replaces the token; `--headless` runs without windows; `--channel chrome` uses an installed browser instead of downloading Chromium. In the repo, `pnpm bridge` runs it from source.
  - The package is one bundle (the workspace packages and zod inlined); Playwright is its only dependency. The bridge reports `package.json`'s version in its hello.
  - `vp run bridge:release` asks for the bump with **bumpp** (patch, minor, major; or pass one), runs the checks and tests, then bumpp bumps, commits and tags `bridge-v<version>`, and the script pushes main and that tag, follows the workflow run with `gh` (each step, then success or the failed log) and links to npm's staged packages page. The tag runs `.github/workflows/publish-bridge.yml`, which stages the version with **npm trusted publishing**: no npm token is stored anywhere, and the package carries provenance pointing at the workflow run. The trusted publisher may only stage (`npm stage publish`), so a version goes live only when the owner approves it on npmjs.com with 2FA. `pnpm bridge:publish` publishes from the owner's computer instead (the first release had to, since trusted publishing is set up on an existing package).
  - The UI says `@latest`, because `npx` otherwise keeps running whatever version it cached first.
- **It dials out.** One WebSocket to `/api/bridge/connect` (a Nitro handler, `features.websocket`) with `Authorization: Bearer sbb_…`. Nothing listens on the owner's computer, and it works from behind NAT. It reconnects with backoff.
- **Bridge tokens are like agent tokens:** SHA-256 hashed in `bridge_tokens`, bound to one workspace, made and revoked under **Settings › Bridge**. Revoking disconnects at once. One live bridge per workspace; a new connection replaces the old one. The hub records the bridge's hello (version, browser, platform) and last connection.
- **The protocol is a closed command set** (`@scrapbook/sites/protocol`, version 1). The hub sends `{t: "cmd", id, cmd}`; the bridge validates it with zod and answers `{t: "result", id, ok, data | error + code}`. It also sends page events and answers the hub's pings (every 25 s; three missed and the hub drops it). Commands:
  - sessions: `open` (domains, optional saved state and user agent), `close`, `list`, `focus`;
  - pages: `navigate`, `snapshot`, `screenshot`, `check`, `waitFor`;
  - input: `click`, `fill`, `press`, `fillSecret`;
  - capture: `storageState`, `network`.
- **What keeps it from being a remote browser anyone can drive:**
  - No command runs code the hub sends. The only scripts in pages are fixed strings in the bridge (snapshot, page text, user agent).
  - Each browser session is an isolated browser context opened with a list of domains. `navigate` stays inside them and refuses private and LAN hosts, by name and by resolved address, unless the bridge was started with `--allow-private`.
  - `fillSecret` types a credential only after checking, on the element itself right before typing, that its frame is on the credential domains and its window on the session's. A stale element fails instead of typing elsewhere. Typed secrets are scrubbed from every later result and error.
  - Snapshots never read field values. Reported URLs lose their query values. Network capture keeps metadata only: method, URL, status, resource type and header names.
  - The terminal logs each command without values.
- **The registry of connected bridges lives in the web process**, next to the pg-boss workers that drive it ([0006](0006-runtime-vps-postgres-pgboss.md)). Work that needs the bridge fails at once with "No bridge is connected…" rather than queueing.
- **Settings › Bridge → Try it** opens a page in the bridge's browser and shows the screenshot, what detection found, and the outline the AI proposer would see.

## Why

- Signing in needs a real browser, and often a person: CAPTCHAs, codes, passkeys, "is this you?" pages. The owner's own browser on a home connection is also what sites expect; a datacenter IP running headless Chromium is what they block.
- An outbound socket with a closed command set gives the hub what it needs without giving it a shell or a debugger on the owner's computer.

## Ruled out

- **Chrome DevTools Protocol over the network** (`connectOverCDP`, a remote debugging port): it hands the hub arbitrary code execution in the browser.
- **A browser extension:** store review, and a much larger surface (every tab, the owner's own profile). Maybe later, for driving the owner's everyday profile.
- **Headless Chromium on the server for sign-ins:** nobody to hand over to, and the IP and fingerprint get blocked. It may come back for capabilities that don't need a person ([0035](0035-site-capabilities.md)).

## Revisit when

- The app runs more than one web process (the registry would need a shared bus, or sticky routing).
- The owner wants it without Node (a single binary) or always running (a login item).
