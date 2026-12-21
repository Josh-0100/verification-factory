import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { checkoutOf } from "./git.mjs";

const visitFile = (gitDir, session) => join(gitDir, "verification-factory", encodeURIComponent(session ?? "unnamed"));

function nothingIfMissing(e) {
  if (e.code === "ENOENT") return null;
  throw e;
}

async function checkoutHolding(folder, project) {
  const here = await checkoutOf(folder);
  if (here?.repository === project.repository) return here;
  const isUnreadable = !here && (await lstat(join(folder, ".git")).catch(nothingIfMissing));
  if (isUnreadable) return { unreadable: folder };
  const parent = dirname(here?.top ?? folder);
  return parent === folder ? null : checkoutHolding(parent, project);
}

async function recordVisit({ gitDir, top }, session) {
  const file = visitFile(gitDir, session);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, top);
}

async function whereIsIt(gitDir, topWhenVisited) {
  const pointer = await readFile(join(gitDir, "gitdir"), "utf8").catch(nothingIfMissing);
  return pointer ? dirname(resolve(gitDir, pointer.trim())) : topWhenVisited;
}

async function visitedCheckouts({ repository }, session) {
  const linked = (await readdir(join(repository, "worktrees")).catch(nothingIfMissing)) ?? [];
  const visited = [];
  for (const gitDir of [repository, ...linked.map((name) => join(repository, "worktrees", name))]) {
    const topWhenVisited = await readFile(visitFile(gitDir, session), "utf8").catch(nothingIfMissing);
    if (topWhenVisited) visited.push({ gitDir, top: await whereIsIt(gitDir, topWhenVisited) });
  }
  return visited;
}

const stillHolds = async (gitDir, folder) => (await checkoutOf(folder))?.gitDir === gitDir;

export async function foldersToCheck(projectDir, { cwd, session_id: session }) {
  const project = await checkoutOf(projectDir);
  if (!project) return [];
  const here = cwd ? await checkoutHolding(cwd, project) : null;
  if (here?.gitDir && here.gitDir !== project.gitDir) await recordVisit(here, session);
  const others = (await visitedCheckouts(project, session)).filter(({ gitDir }) => gitDir !== project.gitDir);
  const followed = await Promise.all(
    others.map(async (checkout) => {
      const current = checkout.gitDir === here?.gitDir ? here : checkout;
      const folder = join(current.top, project.prefix);
      return { folder, problem: (await stillHolds(current.gitDir, folder)) ? null : "gone" };
    }),
  );
  return here?.unreadable ? [...followed, { folder: here.unreadable, problem: "unreadable" }] : followed;
}
