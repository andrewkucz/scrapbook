/**
 * Releases the bridge to npm as `scrapbridge` (ADR 0032). Run from the repo root:
 *
 *   vp run bridge:release [patch|minor|major|x.y.z] [--local] [--dry-run]
 *     Lists what changed since the last release and asks for the bump (bumpp's prompt), unless
 *     one is given. Then runs the checks and tests (they start their own Postgres), and bumpp
 *     bumps package.json, commits and tags `bridge-v<version>`; this pushes main and that tag.
 *     The tag starts the "Publish the bridge" workflow, which stages the version on npm; it goes
 *     live when the owner approves it on npmjs.com with 2FA.
 *     With --local, this computer publishes before pushing (a fallback). --dry-run stops after
 *     the prompt and says what would happen.
 *
 *   vp run bridge:publish [--otp <code>] [--dry-run]
 *     Builds and publishes the current version, unless npm already has it. The workflow runs
 *     this too. In CI it runs `npm stage publish`: trusted publishing signs in and adds
 *     provenance, and the trusted publisher may only stage, so nothing goes live without the
 *     owner's approval. Here it publishes with pnpm, signed in by `vp pm login` (`pnpm login`):
 *     pnpm keeps that sign-in in its own auth file, which npm doesn't read. Options go to the
 *     publish.
 *
 *   node apps/bridge/scripts/release.ts pack [dir]
 *     Builds the exact tarball that would be published, to try it first:
 *     `npx --package ./scrapbridge-<version>.tgz scrapbridge --help`.
 *
 * What's published is staged, not packed from apps/bridge: the bundle (which inlines the
 * workspace packages and zod), the README, the repo's LICENSE, and package.json without
 * scripts and dev dependencies, so Playwright is the only dependency.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import {
  versionBump,
  versionBumpInfo,
  type VersionBumpOptions,
  type VersionBumpRelease,
} from "bumpp";

const NAME = "scrapbridge";
const WORKFLOW = "https://github.com/andrewkucz/scrapbook/actions/workflows/publish-bridge.yml";
const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(pkgDir, "../..");
const pkgFile = path.join(pkgDir, "package.json");
const inCi = !!process.env.CI;
/** bumpp edits only the bridge's package.json; this script does the push. */
const BUMP: VersionBumpOptions = { cwd: pkgDir, files: ["package.json"], printCommits: false };

class ReleaseError extends Error {}

function run(cmd: string, args: string[]) {
  console.log(`\n$ ${cmd} ${args.join(" ")}`);
  const result = spawnSync(cmd, args, { cwd: root, stdio: "inherit" });
  if (result.status !== 0) throw new ReleaseError(`${cmd} ${args.join(" ")} failed`);
}

function output(cmd: string, args: string[]): string | null {
  try {
    return execFileSync(cmd, args, { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
  } catch {
    return null;
  }
}

const currentVersion = () =>
  (JSON.parse(readFileSync(pkgFile, "utf8")) as { version: string }).version;

const onNpm = (version: string) =>
  output("npm", ["view", `${NAME}@${version}`, "version"]) === version;

function requireSignIn() {
  if (output("pnpm", ["whoami"]) === null) {
    throw new ReleaseError("You aren't signed in to npm. Run: vp pm login (or pnpm login)");
  }
}

function parse(version: string): [number, number, number] {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!m) throw new ReleaseError(`"${version}" isn't a version like 1.2.3 (no prereleases)`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compare(a: string, b: string): number {
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}

/**
 * Waits until npm lists the version. A publish from here can return before it's live: with
 * 2FA, npm may stage it until it's approved in the browser.
 */
async function waitForNpm(version: string) {
  if (onNpm(version)) return;
  console.log(`\nWaiting for npm to list ${NAME}@${version} (approve it in the browser if asked)…`);
  for (let waited = 0; waited < 15 * 60; waited += 5) {
    await sleep(5000);
    if (onNpm(version)) return;
  }
  throw new ReleaseError(`npm still doesn't list ${NAME}@${version} after 15 minutes`);
}

/** Commits since the last release that touch the bridge or the workspace packages it bundles. */
function printChanges(current: string) {
  const since = `bridge-v${current}`;
  if (!output("git", ["rev-parse", "--quiet", "--verify", `refs/tags/${since}`])) return;
  const log = output("git", [
    "log",
    "--oneline",
    "--no-decorate",
    `${since}..HEAD`,
    "--",
    "apps/bridge",
    "packages",
  ]);
  console.log(`\nSince ${since} (apps/bridge and packages):`);
  console.log(log ? log.replace(/^/gm, "  ") : "  nothing");
  console.log();
}

function stage(): string {
  const {
    scripts: _scripts,
    devDependencies: _dev,
    ...manifest
  } = JSON.parse(readFileSync(pkgFile, "utf8")) as Record<string, unknown> & {
    dependencies?: Record<string, string>;
  };
  for (const [dep, spec] of Object.entries(manifest.dependencies ?? {})) {
    if (/^(workspace|catalog):/.test(spec))
      throw new ReleaseError(`Dependency ${dep} is "${spec}": published ones need a real version`);
  }
  const dir = path.join(mkdtempSync(path.join(tmpdir(), `${NAME}-`)), "package");
  cpSync(path.join(pkgDir, "dist"), path.join(dir, "dist"), { recursive: true });
  cpSync(path.join(pkgDir, "README.md"), path.join(dir, "README.md"));
  cpSync(path.join(root, "LICENSE"), path.join(dir, "LICENSE"));
  writeFileSync(path.join(dir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return dir;
}

/** Builds the bundle and checks it reports the version npm will get. */
function build(version: string) {
  run("pnpm", ["--filter", NAME, "build"]);
  const built = output("node", [path.join(pkgDir, "dist/cli.mjs"), "--version"]);
  if (built !== version) throw new ReleaseError(`The build says ${built}, package.json ${version}`);
}

function pack(dest: string) {
  build(currentVersion());
  const dir = stage();
  try {
    run("npm", ["pack", dir, "--pack-destination", path.resolve(dest)]);
  } finally {
    rmSync(path.dirname(dir), { recursive: true, force: true });
  }
}

async function publish(options: string[] = []) {
  const version = currentVersion();
  const tag = process.env.GITHUB_REF_TYPE === "tag" ? process.env.GITHUB_REF_NAME : null;
  if (tag && tag !== `bridge-v${version}`) {
    throw new ReleaseError(`Tag ${tag} doesn't match package.json's version ${version}`);
  }
  if (onNpm(version)) {
    console.log(`${NAME}@${version} is already on npm: nothing to publish.`);
    return;
  }
  // In CI, npm trusted publishing signs in during the publish itself. The trusted publisher is
  // only allowed to stage (npm's recommendation): the owner approves each version with 2FA.
  if (!inCi) requireSignIn();
  build(version);
  const dir = stage();
  try {
    if (inCi)
      run("npm", ["stage", "publish", dir, "--access", "public", "--provenance", ...options]);
    else run("pnpm", ["publish", dir, "--access", "public", "--no-git-checks", ...options]);
  } finally {
    rmSync(path.dirname(dir), { recursive: true, force: true });
  }
  const dryRun = options.includes("--dry-run");
  if (!inCi && !dryRun) await waitForNpm(version);
  if (dryRun) console.log(`\n✓ Dry run of ${NAME}@${version}: nothing sent`);
  else if (inCi) {
    console.log(
      `\n✓ Staged ${NAME}@${version}. It goes live once approved on npmjs.com (${NAME} → staged versions).`,
    );
  } else console.log(`\n✓ Published ${NAME}@${version}: https://www.npmjs.com/package/${NAME}`);
}

async function release(bump: string | undefined, local: boolean, dryRun: boolean) {
  if (output("git", ["rev-parse", "--abbrev-ref", "HEAD"]) !== "main") {
    throw new ReleaseError("Release from main");
  }
  if (output("git", ["status", "--porcelain"])) {
    throw new ReleaseError("Commit or stash your changes first");
  }
  run("git", ["fetch", "--quiet", "--tags", "origin", "main"]);
  if (output("git", ["rev-list", "--count", "HEAD..origin/main"]) !== "0") {
    throw new ReleaseError("main is behind origin/main: pull first");
  }
  if (local) requireSignIn();

  const current = currentVersion();
  printChanges(current);
  // bumpp's prompt: patch, minor, major and so on (Ctrl-C to stop).
  const { state } = await versionBumpInfo({
    ...BUMP,
    release: (bump ?? "prompt") as VersionBumpRelease,
  });
  const next = state.newVersion;
  if (compare(next, current) <= 0) throw new ReleaseError(`${next} isn't newer than ${current}`);
  const tag = `bridge-v${next}`;
  if (output("git", ["rev-parse", "--quiet", "--verify", `refs/tags/${tag}`])) {
    throw new ReleaseError(`Tag ${tag} already exists`);
  }
  if (onNpm(next)) throw new ReleaseError(`${NAME}@${next} is already on npm`);
  if (dryRun) {
    console.log(`\n✓ Dry run: would check and test, commit "${NAME} ${next}", tag ${tag},`);
    console.log(`  ${local ? "publish from here, " : ""}then push main and ${tag}.`);
    return;
  }

  // Pushing to main deploys (and pushes any other local commits), so this checks what any push does.
  run("pnpm", ["check"]);
  run("vp", ["test", "run"]);

  await versionBump({
    ...BUMP,
    release: next as VersionBumpRelease,
    commit: `${NAME} %s`,
    tag: "bridge-v%s",
    push: false,
    confirm: false,
  });
  if (local) {
    try {
      await publish();
    } catch (e) {
      console.error(`\nThe commit and tag ${tag} are only on this computer. Once it's fixed:`);
      console.error(`  vp run bridge:publish && git push --atomic origin main ${tag}`);
      console.error("(If npm wants a one-time password, add --otp <code> after bridge:publish.)");
      throw e;
    }
  }
  // Only this tag: bumpp's own push would send every local tag.
  run("git", ["push", "--atomic", "origin", "main", tag]);
  console.log(
    local
      ? `\n✓ Released ${NAME}@${next}. (The workflow will see it's on npm already and skip.)`
      : `\n✓ Pushed ${tag}. The workflow stages it on npm in a minute or two (${WORKFLOW}).` +
          `\n  Then approve it on npmjs.com (${NAME} → staged versions, with 2FA) to publish it.`,
  );
}

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === "publish") await publish(rest);
  else if (command === "pack") pack(rest[0] ?? process.cwd());
  else if (command === "release")
    await release(
      rest.find((a) => !a.startsWith("--")),
      rest.includes("--local"),
      rest.includes("--dry-run"),
    );
  else {
    throw new ReleaseError(
      "Usage: release.ts release [bump] [--local] [--dry-run] | publish [--otp <code>] [--dry-run] | pack [dir]",
    );
  }
} catch (e) {
  console.error(`\n✗ ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
