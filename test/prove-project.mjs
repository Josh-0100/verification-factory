import { spawnSync } from "node:child_process";
import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { prove } from "../src/prove.mjs";
import { temporaryFolder } from "./helpers.mjs";

const CONFIG = {
  stages: [
    { id: "words", label: "Words", checks: [{ name: "no bad", run: "! grep -q bad a.txt" }, { name: "limit", run: "sh limit.sh" }] },
    { id: "later", label: "Later", checks: [{ name: "b is fine", run: "grep -q fine b.txt || { echo b is not fine; exit 1; }" }] },
  ],
};

export const FACTORY = join(import.meta.dirname, "..", "bin", "factory.mjs");
export const inGit = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" }).stdout;
export function save(top) {
  inGit(top, "add", "-A");
  inGit(top, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "base");
}
export const oneCheck = (run, more) => ({ stages: [{ id: "words", label: "Words", checks: [{ name: "no bad", run, ...more }] }] });
export const outcomes = async (top, cases) => (await prove(top, cases.map((c, i) => ({ name: `case ${i}`, ...c })))).results.map((r) => r.outcome);

export async function repository(config = CONFIG) {
  const top = await realpath(await temporaryFolder("vf-prove-test-"));
  const files = { "factory.config.json": JSON.stringify(config), "a.txt": "good", "b.txt": "fine", "limit.sh": 'test "$(wc -c < a.txt)" -le 10', ".gitignore": ".factory/\nsecret.txt\n" };
  for (const [name, text] of Object.entries(files)) await writeFile(join(top, name), text);
  inGit(top, "init", "-q");
  save(top);
  return top;
}
export const breakA = { file: "a.txt", replace: "good", with: "bad" };
export const breakB = { file: "b.txt", write: "broken" };
export const unblock = { file: "factory.config.json", write: JSON.stringify({ ...CONFIG, hook: { block: false } }) };
export const tooLong = [{ file: "a.txt", write: "good but far too long" }];
