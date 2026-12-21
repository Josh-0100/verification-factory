import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { copyOf, temporaryFolder } from "./helpers.mjs";

const execute = promisify(execFile);

export const TESTS = `import { test } from "node:test";
test("adds", () => {
  const total = add(1, 2);
  assert.equal(total, 3);
});

test("takes away", () => {
  const rest = takeAway(3, 2);
  assert.equal(rest, 1);
});
`;
export const git = (cwd, ...args) => execute("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd });
export async function put(root, files) {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text);
  }
}
export const save = async (root) => {
  await git(root, "add", "-A");
  await git(root, "commit", "-qm", "saved");
};
export async function repository(files = {}, options = {}) {
  const root = await temporaryFolder("vf-loosened-");
  await copyOf([files, options], (original) => fillRepository(original, files, options), root);
  return root;
}
async function fillRepository(root, files, { remote = true, tests = "true" }) {
  const config = { stages: [{ id: "all", label: "All", checks: [{ name: "code", run: "! grep -q bad a.txt" }, { name: "tests", run: tests }] }] };
  await put(root, { "factory.config.json": JSON.stringify(config), "package.json": '{"scripts":{"test":"true"}}', "a.txt": "good", ".gitignore": ".factory/\n", "test/sums.test.mjs": TESTS, ...files });
  await git(root, "init", "-q", "--template=");
  await save(root);
  if (remote) await git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
}
