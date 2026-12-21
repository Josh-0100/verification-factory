import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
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

const recordFile = (repository) => join(repository, "verification-factory-approved.json");

async function readRecord({ repository, prefix }) {
  const text = await readFile(recordFile(repository), "utf8").catch((e) => {
    if (e.code === "ENOENT") return "{}";
    throw e;
  });
  const all = JSON.parse(text);
  return { all, mine: { commit: null, approved: [], ...all[prefix] } };
}

async function updateRecord(checkout, change) {
  const { all, mine } = await readRecord(checkout);
  await writeFile(recordFile(checkout.repository), JSON.stringify({ ...all, [checkout.prefix]: { ...mine, ...change } }, null, 2) + "\n");
}

export async function approvedVersion(root) {
  const checkout = await checkoutOf(root);
  if (!checkout?.head) return null;
  const { head } = checkout;
  const [{ mine }, remote] = await Promise.all([readRecord(checkout), remoteBranch(root, head)]);
  if (remote) return { ...remote, head, approved: mine.approved };
  const shared = mine.commit && (await whereTheyMeet(root, head, mine.commit));
  if (!shared) await updateRecord(checkout, { commit: head });
  return { commit: shared || head, head, from: "the last version you approved", approved: mine.approved, isLocal: true };
}

export async function acceptCommit(root, commit) {
  const checkout = await checkoutOf(root);
  const { mine } = await readRecord(checkout);
  if (mine.commit !== commit) await updateRecord(checkout, { commit });
}

export async function approve(root, loosened) {
  const checkout = await checkoutOf(root);
  const { mine } = await readRecord(checkout);
  await updateRecord(checkout, { approved: [...new Set([...mine.approved, ...loosened])] });
}

function blobId(content, like) {
  return createHash(like.length === 64 ? "sha256" : "sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

export async function filesSince(root, commit) {
  const [tree, listed] = await Promise.all([git(root, ["ls-tree", "-r", "-z", commit]), git(root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"])]);
  if (tree === null || listed === null) throw new Error(`git could not list the files at ${commit}`);
  const before = new Map(
    tree.split("\0").filter(Boolean).map((entry) => {
      const [about, path] = entry.split("\t");
      return [path, about.split(" ")[2]];
    }),
  );
  const now = new Set(listed.split("\0").filter(Boolean));
  const changed = async (path) => {
    const content = await readFile(join(root, path)).catch(() => null);
    return !content || !before.has(path) || blobId(content, before.get(path)) !== before.get(path);
  };
  const textNow = (path) => readFile(join(root, path), "utf8").catch(() => null);
  return {
    pathsBefore: [...before.keys()],
    pathsNow: [...now],
    textNow,
    textBefore: async (path) => {
      if (!before.has(path)) return null;
      return (await changed(path)) ? git(root, ["cat-file", "blob", before.get(path)]) : textNow(path);
    },
    changed,
  };
}
