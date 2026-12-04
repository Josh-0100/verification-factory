import { delimiter } from "node:path";
import { fileURLToPath } from "node:url";

export const FACTORY = "factory";

const inThisPackage = (relative) => fileURLToPath(new URL(`../${relative}`, import.meta.url));

export function thisMachinesFactory() {
  const bin = inThisPackage("bin/factory.mjs");
  if (bin.includes("/node_modules/") || bin.includes("/_npx/")) return "npx verification-factory";
  return `node "${bin}"`;
}

export function envWhereFactoryIsThisOne(env) {
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const path = [inThisPackage("shim"), env[pathKey]].filter(Boolean).join(delimiter);
  return { ...env, [pathKey]: path, FACTORY_NODE: process.execPath };
}
