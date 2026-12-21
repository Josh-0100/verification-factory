import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, readdir, readlink, realpath, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { listSourceFiles } from "./config.mjs";
import { checkoutOf, git } from "./git.mjs";
import { DIR } from "./store.mjs";

const TOO_BIG_TO_READ = 10_000_000;

const neverTheSameTwice = () => `unknown:${randomUUID()}`;
const isSettingsFile = (path) => basename(path).startsWith(".env") && !path.endsWith("/");
const belongsToTheFactory = (path) => path.split("/").includes(DIR);
const listed = (names) => (names ?? "").split("\0").filter(Boolean);
const lastTouched = (s) => `${s.mode}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;

async function contentOf(file, s) {
  if (s.size > TOO_BIG_TO_READ) return lastTouched(s);
  return readFile(file).catch(() => lastTouched(s));
}

async function addPath(hash, folder, path, repository) {
  const full = join(folder, path);
  hash.update(`\0${path}\0`);
  const s = await lstat(full).catch(() => null);
  if (!s) return hash.update("gone");
  if (s.isDirectory()) return addNestedRepository(hash, full, repository);
  hash.update(`${s.mode}:${s.size}\0`);
  if (s.isFile()) return hash.update(await contentOf(full, s));
  if (s.isSymbolicLink()) {
    hash.update(await readlink(full));
    const target = await stat(full).catch(() => null);
    if (target?.isFile()) hash.update(await contentOf(full, target));
  }
}

async function addNestedRepository(hash, folder, outer) {
  const inner = await checkoutOf(folder);
  if (!inner || inner.prefix !== "" || inner.repository === outer) return;
  const withoutItsCommands = ["-c", "core.fsmonitor=false", "ls-files", "-z"];
  const [files, ignored] = await Promise.all([
    git(folder, [...withoutItsCommands, "--cached", "--others", "--exclude-standard"]),
    git(folder, [...withoutItsCommands, "--others", "--ignored", "--exclude-standard", "--directory"]),
  ]);
  if ([files, ignored].includes(null)) hash.update(neverTheSameTwice());
  for (const path of [...new Set([...listed(files), ...listed(ignored).filter(isSettingsFile)])].sort()) {
    if (belongsToTheFactory(path)) continue;
    const s = await lstat(join(folder, path)).catch(() => null);
    if (s?.isDirectory()) await addPath(hash, folder, path, inner.repository);
    else hash.update(`\0${path}\0${s ? lastTouched(s) : "gone"}`);
  }
}

function hiddenFromDiff(index) {
  return listed(index).flatMap((entry) => {
    const [, tag, mode, path] = entry.match(/^(\S) (\d+) \S+ \d\t([^]*)$/) ?? [];
    return mode === "160000" || /[Sa-z]/.test(tag) ? [path] : [];
  });
}

async function addCheckout(hash, { top, repository }, commit) {
  const [changed, untracked, ignored, index] = await Promise.all([
    git(top, ["diff", commit, "--name-only", "-z", "--no-renames", "--no-relative", "--ignore-submodules=all"]),
    git(top, ["ls-files", "--others", "--exclude-standard", "-z"]),
    git(top, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"]),
    git(top, ["ls-files", "--stage", "-v", "-z"]),
  ]);
  hash.update(commit);
  if ([changed, untracked, ignored, index].includes(null)) hash.update(neverTheSameTwice());
  const paths = [...listed(changed), ...listed(untracked), ...listed(ignored).filter(isSettingsFile), ...hiddenFromDiff(index)];
  for (const path of [...new Set(paths)].sort()) if (!belongsToTheFactory(path)) await addPath(hash, top, path, repository);
}

async function addFolder(hash, folder) {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const kept = entries.filter((e) => e.name !== ".git" && e.name !== DIR);
  for (const e of kept.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (e.isDirectory()) await addFolder(hash, join(folder, e.name));
    else await addPath(hash, folder, e.name);
  }
}

async function addWatched(hash, root, path) {
  const target = await realpath(join(root, path)).catch(() => null);
  const isFolder = target && (await stat(target)).isDirectory();
  hash.update(`\0${path}\0`);
  if (isFolder) await addFolder(hash, target);
  else await addPath(hash, root, path);
}

export async function fingerprint(root, watch = []) {
  const hash = createHash("sha256");
  for (const path of watch) await addWatched(hash, root, path);
  const [commit, checkout] = await Promise.all([git(root, ["rev-parse", "--verify", "-q", "HEAD"]), checkoutOf(root)]);
  const ignoredByGit = checkout?.prefix && (await git(checkout.top, ["check-ignore", "-q", checkout.prefix])) !== null;
  if (commit && checkout && !ignoredByGit) {
    await addCheckout(hash, checkout, commit.trim());
    return "git:" + hash.digest("hex").slice(0, 16);
  }
  for (const f of await listSourceFiles(root, ["."], [""])) {
    const s = await stat(join(root, f)).catch(() => null);
    if (s) hash.update(`${f}:${s.size}:${s.mtimeMs}\n`);
  }
  return "fs:" + hash.digest("hex").slice(0, 16);
}
