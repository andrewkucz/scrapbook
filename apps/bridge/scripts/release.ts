/**
 * Releases the bridge to npm as `scrapbridge` (ADR 0032). Run from the repo root:
 *
 *   pnpm bridge:release <patch|minor|major|x.y.z> [--local]
 *     Runs the checks, bumps the version, commits, tags `bridge-v<version>` and pushes. The tag
 *     starts the "Publish the bridge" workflow, which publishes with npm trusted publishing.
 *     With --local, this computer publishes before pushing (the first release, or a fallback).
 *
 *   pnpm bridge:publish
 *     Builds and publishes the current version from here, unless npm already has it. The
 *     workflow runs this too.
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
import { fileURLToPath } from "node:url";

const NAME = "scrapbridge";
const WORKFLOW = "https://github.com/andrewkucz/scrapbook/actions/workflows/publish-bridge.yml";
const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(pkgDir, "../..");
const pkgFile = path.join(pkgDir, "package.json");
const inCi = !!process.env.CI;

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

function parse(version: string): [number, number, number] {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!m) throw new ReleaseError(`"${version}" isn't a version like 1.2.3`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compare(a: string, b: string): number {
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}

/** The version to release. The current one is allowed while npm doesn't have it (the first release). */
function nextVersion(current: string, bump: string): string {
  const [major, minor, patch] = parse(current);
  if (bump === "patch") return `${major}.${minor}.${patch + 1}`;
  if (bump === "minor") return `${major}.${minor + 1}.0`;
  if (bump === "major") return `${major + 1}.0.0`;
  if (compare(bump, current) < 0) throw new ReleaseError(`${bump} is older than ${current}`);
  return bump;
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

function publish() {
  const version = currentVersion();
  const tag = process.env.GITHUB_REF_TYPE === "tag" ? process.env.GITHUB_REF_NAME : null;
  if (tag && tag !== `bridge-v${version}`) {
    throw new ReleaseError(`Tag ${tag} doesn't match package.json's version ${version}`);
  }
  if (onNpm(version)) {
    console.log(`${NAME}@${version} is already on npm: nothing to publish.`);
    return;
  }
  // In CI, npm trusted publishing signs in during `npm publish` itself.
  if (!inCi && output("npm", ["whoami"]) === null) {
    throw new ReleaseError("You aren't signed in to npm. Run: npm login");
  }
  build(version);
  const dir = stage();
  try {
    run("npm", ["publish", dir, "--access", "public"]);
  } finally {
    rmSync(path.dirname(dir), { recursive: true, force: true });
  }
  console.log(`\n✓ Published ${NAME}@${version}: https://www.npmjs.com/package/${NAME}`);
}

function release(bump: string | undefined, local: boolean) {
  if (!bump)
    throw new ReleaseError("Usage: pnpm bridge:release <patch|minor|major|x.y.z> [--local]");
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
  const current = currentVersion();
  const next = nextVersion(current, bump);
  const tag = `bridge-v${next}`;
  if (output("git", ["rev-parse", "--quiet", "--verify", `refs/tags/${tag}`])) {
    throw new ReleaseError(`Tag ${tag} already exists`);
  }
  if (onNpm(next)) throw new ReleaseError(`${NAME}@${next} is already on npm`);
  if (local && output("npm", ["whoami"]) === null) {
    throw new ReleaseError("You aren't signed in to npm. Run: npm login");
  }

  // Pushing to main deploys (and pushes any other local commits), so this checks what any push does.
  run("pnpm", ["check"]);
  run("vp", ["test", "run"]);

  if (next !== current) {
    const text = readFileSync(pkgFile, "utf8");
    writeFileSync(pkgFile, text.replace(`"version": "${current}"`, `"version": "${next}"`));
    run("git", ["commit", "--quiet", "-m", `scrapbridge ${next}`, "--", pkgFile]);
  }
  run("git", ["tag", "--annotate", tag, "--message", `scrapbridge ${next}`]);
  if (local) {
    try {
      publish();
    } catch (e) {
      console.error(`\nThe commit and tag ${tag} are only on this computer. Once it's fixed:`);
      console.error(`  pnpm bridge:publish && git push --atomic origin main ${tag}`);
      throw e;
    }
  }
  run("git", ["push", "--atomic", "origin", "main", tag]);
  console.log(
    local
      ? `\n✓ Released ${NAME}@${next}. (The workflow will see it's on npm already and skip.)`
      : `\n✓ Pushed ${tag}. The workflow publishes it in a minute or two: ${WORKFLOW}`,
  );
}

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === "publish") publish();
  else if (command === "pack") pack(rest[0] ?? process.cwd());
  else if (command === "release")
    release(
      rest.find((a) => !a.startsWith("--")),
      rest.includes("--local"),
    );
  else throw new ReleaseError("Usage: release.ts release <bump> [--local] | publish | pack [dir]");
} catch (e) {
  console.error(`\n✗ ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
