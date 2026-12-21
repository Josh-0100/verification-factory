import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { syntaxCheck } from "../src/checks/syntax.mjs";
import { project } from "./helpers.mjs";

test("every file that doesn't parse is named with its error, in the same order each time", async () => {
  const good = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`good${i}.mjs`, "export const a = 1;\n"]));
  const root = await project({}, good);
  assert.deepEqual(await syntaxCheck(root, ["."]), { ok: true, output: "12 of 12 files parse." });
  await writeFile(join(root, "b.mjs"), "const = 1;\n");
  await mkdir(join(root, "lib"));
  await writeFile(join(root, "lib", "z.js"), "function (\n");
  const { ok, output } = await syntaxCheck(root, ["."]);
  assert.equal(ok, false);
  assert.match(output, /12 of 14 files parse\.$/);
  assert.match(output, /FAIL b\.mjs\n[^]*SyntaxError[^]*FAIL lib\/z\.js\n[^]*SyntaxError/);
  assert.equal((await syntaxCheck(root, ["."])).output, output);
});
