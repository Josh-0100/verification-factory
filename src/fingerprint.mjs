import { createHash, randomUUID } from "node:crypto";
import { lstat, readdir, readlink, realpath, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { checkoutOf, git } from "./git.mjs";
import { DIR } from "./store.mjs";

const neverTheSameTwice = () => `unknown:${randomUUID()}`;
const isSettingsFile = (path) => basename(path).startsWith(".env") && !path.endsWith("/");
const belongsToTheFactory = (path) => path.split("/").includes(DIR);
const listed = (names) => names.split("\0").filter(Boolean);
const lastTouched = (s) => `${s.mode}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;

async function describePath(folder, path, repository) {
  const full = join(folder, path);
  const s = await lstat(full).catch(() => null);
  if (!s) return `${path}\0gone`;
  if (s.isDirectory()) return `${path}\0${await describeNestedRepository(full, repository)}`;
  if (!s.isSymbolicLink()) return `${path}\0${lastTouched(s)}`;
  const target = await stat(full).catch(() => null);
  return `${path}\0${await readlink(full)}\0${target?.isFile() ? lastTouched(target) : ""}`;
}

async function describeRepository(top, repository) {
  const list = (...which) => git(top, ["ls-files", "-z", "--others", "--exclude-standard", ...which]);
  const [files, ignored] = await Promise.all([list("--cached"), list("--ignored", "--directory")]);
  if (files === null || ignored === null) return neverTheSameTwice();
  const paths = [...new Set([...listed(files), ...listed(ignored).filter(isSettingsFile)])].filter((path) => !belongsToTheFactory(path));
  return (await Promise.all(paths.sort().map((path) => describePath(top, path, repository)))).join("\0");
}

async function describeNestedRepository(folder, outer) {
  const inner = await checkoutOf(folder);
  const isSeparate = inner && inner.prefix === "" && inner.repository !== outer;
  return isSeparate ? describeRepository(folder, inner.repository) : "";
}

async function describeFolder(folder, leaveOut, seen = new Set()) {
  const real = await realpath(folder);
  if (seen.has(real)) return "";
  seen.add(real);
  const described = [];
  for (const name of (await readdir(folder).catch(() => [])).sort()) {
    if (leaveOut.includes(name)) continue;
    const full = join(folder, name);
    const isFolder = (await stat(full).catch(() => null))?.isDirectory();
    described.push(isFolder ? `${name}\0${await describeFolder(full, leaveOut, seen)}` : await describePath(folder, name));
  }
  return described.join("\0");
}

async function describeWatched(root, path) {
  const isFolder = (await stat(join(root, path)).catch(() => null))?.isDirectory();
  return isFolder ? `${path}\0${await describeFolder(join(root, path), [".git", DIR])}` : describePath(root, path);
}

export async function fingerprint(root, watch = []) {
  const hash = createHash("sha256");
  for (const path of watch) hash.update(`${await describeWatched(root, path)}\0`);
  const [commit, checkout] = await Promise.all([git(root, ["rev-parse", "--verify", "-q", "HEAD"]), checkoutOf(root)]);
  const ignoredByGit = checkout?.prefix && (await git(checkout.top, ["check-ignore", "-q", checkout.prefix])) !== null;
  if (checkout && !ignoredByGit) {
    hash.update(`${commit}\0${await describeRepository(checkout.top, checkout.repository)}`);
    return "git:" + hash.digest("hex").slice(0, 16);
  }
  hash.update(await describeFolder(root, [".git", DIR, "node_modules"]));
  return "fs:" + hash.digest("hex").slice(0, 16);
}
