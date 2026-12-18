# scrapbridge

A browser on your computer for [Scrapbook](https://github.com/andrewkucz/scrapbook). Scrapbook uses
it to sign in to your sites, so it can reach the data and actions that sit behind a sign-in. You
watch the browser window and step in for CAPTCHAs and codes.

Needs Node.js 22 or later.

## Use

Create a token in Scrapbook under **Settings › Bridge**, then run this on the computer whose
browser should do the signing in:

```sh
npx scrapbridge@latest --hub https://your-scrapbook.example.com
```

The first time, it asks for the token and downloads Chromium (once per Playwright version, into
Playwright's shared cache). It keeps the hub and token in `~/.scrapbook-bridge/config.json`
(mode 600). After that, start it with:

```sh
npx scrapbridge@latest
```

`pnpm dlx scrapbridge@latest` and `vpx scrapbridge@latest` work the same way.

| Command            | What it does                              |
| ------------------ | ----------------------------------------- |
| `start` (default)  | Connect and wait for work                 |
| `pair --hub <url>` | Save a hub and token (asks for the token) |
| `install-browser`  | Download Chromium now                     |
| `forget`           | Delete the saved hub and token            |

| Option             | What it does                                                    |
| ------------------ | --------------------------------------------------------------- |
| `--hub <url>`      | Hub URL (default: saved, or `SCRAPBOOK_HUB`)                    |
| `--token <token>`  | Bridge token (default: saved, or `SCRAPBOOK_BRIDGE_TOKEN`)      |
| `--headless`       | No windows; sign-ins that need you wait                         |
| `--channel chrome` | Use your installed Chrome (or `msedge`) instead of Chromium     |
| `--allow-private`  | Let the hub open localhost and LAN addresses (development only) |

## What it can do

The bridge dials out to your Scrapbook server over one WebSocket; nothing listens on your computer.
It runs only a fixed set of browser commands (open, click, fill, read a page outline, and so on),
never arbitrary code. It opens pages only on the domains of the site being signed in to, never
local addresses. It types a password only into a field on that site's sign-in domains, and
removes secrets from everything it sends back.

## License

MIT
