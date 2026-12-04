import { fileURLToPath } from "node:url";

export function selfCommand() {
  const bin = fileURLToPath(new URL("../bin/factory.mjs", import.meta.url));
  if (bin.includes("/node_modules/") || bin.includes("/_npx/")) return "npx verification-factory";
  return `node "${bin}"`;
}
