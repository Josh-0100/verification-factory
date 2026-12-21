import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkoutOf, git } from "./git.mjs";

const firstLine = (text) => text?.split("\n")[0] || null;

async function whereTheyMeet(root, head, commit) {
  return commit === head ? head : firstLine(await git(root, ["merge-base", head, commit]));
}

async function remoteBranch(root, head) {
  const refs = await git(root, ["for-each-ref", "--format=%(refname:short) %(objectname) %(symref:short)", "refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master"]);
  const branches = (refs ?? "").split("\n").filter(Boolean).map((line) => line.split(" "));
  const chosen = branches.find(([, , pointsTo]) => pointsTo) ?? branches[0];
  if (!chosen) return null;
  const [name, tip, pointsTo] = chosen;
  const commit = await whereTheyMeet(root, head, tip);
  return commit && { commit, from: pointsTo || name };
}

const recordsFolder = (repository) => join(repository, "verification-factory-approved");
const recordName = ({ prefix, branch }) => `${createHash("sha256").update(`${prefix}\0${branch}`).digest("hex").slice(0, 16)}.json`;

async function whereWeAre(root) {
  const checkout = await checkoutOf(root);
  if (!checkout?.head) return null;
  return { ...checkout, branch: checkout.branch ?? `no branch in ${checkout.gitDir}` };
}

async function readRecords({ repository, prefix, branch }) {
  const folder = recordsFolder(repository);
  const names = await readdir(folder).catch((e) => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  const all = await Promise.all(names.filter((name) => name.endsWith(".json")).map(async (name) => JSON.parse(await readFile(join(folder, name), "utf8"))));
  const here = all.filter((record) => record.prefix === prefix);
  return { mine: here.find((record) => record.branch === branch), others: here.filter((record) => record.branch !== branch && record.commit) };
}

async function writeRecord(where, record) {
  const folder = recordsFolder(where.repository);
  await mkdir(folder, { recursive: true });
  const file = join(folder, recordName(where));
  const draft = `${file}.${process.pid}.${randomUUID()}`;
  await writeFile(draft, JSON.stringify({ prefix: where.prefix, branch: where.branch, commit: null, approved: [], ...record }, null, 2) + "\n");
  await rename(draft, file);
}

async function closestRecord(root, head, records) {
  const shared = await Promise.all(records.map(async (record) => ({ record, commit: await whereTheyMeet(root, head, record.commit) })));
  const related = shared.filter(({ commit }) => commit);
  if (!related.length) return records.length ? records[0] : null;
  const distances = await Promise.all(related.map(async ({ commit }) => Number(await git(root, ["rev-list", "--count", `${commit}..${head}`]))));
  const { record, commit } = related[distances.indexOf(Math.min(...distances))];
  return { ...record, commit };
}

const isStillThere = async (root, commit) => (await git(root, ["cat-file", "-e", `${commit}^{commit}`])) !== null;

export async function approvedVersion(root) {
  const where = await whereWeAre(root);
  if (!where) return null;
  const { head } = where;
  const [{ mine, others }, remote] = await Promise.all([readRecords(where), remoteBranch(root, head)]);
  if (remote) return { ...remote, where, head, approved: mine?.approved ?? [], approvedAt: mine?.approvedAt };
  const known = mine?.commit ? mine : await closestRecord(root, head, others);
  const isLost = known !== null && !(await isStillThere(root, known.commit));
  return {
    where,
    head,
    commit: known && !isLost ? known.commit : head,
    from: "the last version you approved",
    approved: known?.approved ?? [],
    approvedAt: known?.approvedAt,
    isLocal: true,
    isUnrecorded: !mine?.commit,
    ...(isLost && { lost: known.commit }),
  };
}

export const remember = ({ where, isLocal, commit }, approved) => writeRecord(where, { commit: isLocal ? commit : null, approved, approvedAt: commit });
export const acceptCommit = ({ where, head }) => writeRecord(where, { commit: head });

export async function approve(root, loosened) {
  const version = await approvedVersion(root);
  await remember(version, version.lost ? [] : [...new Set([...version.approved, ...loosened])]);
}

export async function changedBetween(root, from, to) {
  const changed = await git(root, ["log", "--format=", "--name-only", "--first-parent", "-m", "--relative", "--no-renames", "-z", `${from}..${to}`]);
  return changed === null ? null : changed.split("\0").filter(Boolean);
}

export async function changedSinceApproved(root) {
  const version = await approvedVersion(root);
  if (!version) return new Set();
  const lists = await Promise.all([git(root, ["diff", "--name-only", "--relative", "-z", version.commit]), git(root, ["ls-files", "--others", "--exclude-standard", "-z"])]);
  return new Set(lists.flatMap((list) => (list ?? "").split("\0").filter(Boolean)));
}

function blobId(content, like) {
  return createHash(like.length === 64 ? "sha256" : "sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

const withUnixLines = (content) => Buffer.from(content.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
const isSameContent = (content, id) => [content, withUnixLines(content)].some((version) => blobId(version, id) === id);

export async function filesSince(root, commit) {
  const [tree, listed] = await Promise.all([git(root, ["ls-tree", "-r", "-z", commit]), git(root, ["ls-files", "-t", "--cached", "--others", "--deleted", "--exclude-standard", "-z"])]);
  if (tree === null || listed === null) throw new Error(`git could not list the files at ${commit}`);
  const before = new Map(
    tree.split("\0").filter(Boolean).map((entry) => {
      const [about, path] = entry.split("\t");
      return [path, about.split(" ")[2]];
    }),
  );
  const entries = listed.split("\0").filter(Boolean).map((entry) => ({ isDeleted: entry.startsWith("R "), path: entry.slice(2) }));
  const now = new Set(entries.map(({ path }) => path));
  for (const { isDeleted, path } of entries) if (isDeleted) now.delete(path);
  const changed = async (path) => {
    const content = await readFile(join(root, path)).catch(() => null);
    return !content || !before.has(path) || !isSameContent(content, before.get(path));
  };
  const textNow = (path) => readFile(join(root, path), "utf8").catch(() => null);
  return {
    pathsBefore: [...before.keys()],
    pathsNow: [...now],
    isOld: (path) => before.has(path),
    textNow,
    textBefore: async (path) => {
      if (!before.has(path)) return null;
      return (await changed(path)) ? git(root, ["cat-file", "blob", before.get(path)]) : textNow(path);
    },
    changed,
  };
}
