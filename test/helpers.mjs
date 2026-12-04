import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function project(config, files = {}) {
  const root = await mkdtemp(join(tmpdir(), "vf-test-"));
  await writeFile(join(root, "factory.config.json"), JSON.stringify(config));
  for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text);
  return root;
}

export const pass = (name = "ok") => ({ name, run: "node -e \"process.exit(0)\"" });
export const fail = (name = "bad") => ({ name, run: "node -e \"console.log('boom'); process.exit(3)\"" });
