import { execFile } from "node:child_process";

const POINTS_GIT_ELSEWHERE = ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE"];

export const envForThisFolder = (env) => Object.fromEntries(Object.entries(env).filter(([name]) => !POINTS_GIT_ELSEWHERE.includes(name)));

export function git(folder, args) {
  const env = { ...envForThisFolder(process.env), GIT_OPTIONAL_LOCKS: "0" };
  return new Promise((resolve) => {
    const child = execFile("git", ["-c", "core.fsmonitor=false", ...args], { cwd: folder, env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }, (failed, stdout) => resolve(failed ? null : stdout));
    child.stdin.end();
  });
}

const REMOTE = "refs/remotes/";
const HEAD_AND_MAIN_BRANCHES = ["HEAD", `--glob=${REMOTE}origin/mai[n]`, `--glob=${REMOTE}origin/maste[r]`];
const DEFAULT_BRANCH = `${REMOTE}origin/HEAD`;
const isCommit = (line) => /^[0-9a-f]{40,64}$/.test(line);

export async function checkoutOf(folder) {
  const found = await git(folder, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-toplevel", "--show-prefix", "--revs-only", ...HEAD_AND_MAIN_BRANCHES, "--symbolic-full-name", ...HEAD_AND_MAIN_BRANCHES, DEFAULT_BRANCH]);
  if (!found) return null;
  const [gitDir, repository, top, prefix, ...refs] = found.split("\n").slice(0, -1);
  const [head = null, ...remoteCommits] = refs.filter(isCommit);
  const [branch, ...remotes] = refs.filter((line) => !isCommit(line));
  const main = remotes[remoteCommits.length] ?? remotes[0];
  return {
    gitDir,
    repository,
    top,
    prefix,
    head,
    branch: branch?.startsWith("refs/") ? branch : null,
    mainBranch: main ? { name: main.slice(REMOTE.length), commit: remoteCommits[remotes.indexOf(main)] ?? main } : null,
  };
}
