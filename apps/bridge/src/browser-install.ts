/**
 * Playwright's Chromium for this bridge version. It lives in Playwright's shared cache
 * (`~/Library/Caches/ms-playwright` on macOS, `~/.cache/ms-playwright` on Linux), not in the
 * package, so it survives `npx` reinstalls and downloads again only when Playwright's pin changes.
 */
import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

import { chromium } from "playwright";

/** Whether the Chromium this Playwright version expects is on disk. */
export async function chromiumInstalled(): Promise<boolean> {
  try {
    await access(chromium.executablePath());
    return true;
  } catch {
    return false;
  }
}

/**
 * Downloads Chromium with Playwright's own installer, showing its progress. `--no-shell` skips
 * the headless shell: the bridge runs full Chromium headless too (see `BrowserController.launch`).
 */
export function installChromium(): Promise<void> {
  const pkg = createRequire(import.meta.url).resolve("playwright/package.json");
  const cli = path.join(path.dirname(pkg), "cli.js");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, "install", "chromium", "--no-shell"], {
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`The Chromium download failed (exit code ${code ?? "none"})`));
    });
  });
}
