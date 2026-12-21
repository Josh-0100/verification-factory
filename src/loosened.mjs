import { basename } from "node:path";
import { acceptCommit, approvedVersion, filesSince } from "./approved.mjs";
import { CONFIG_FILE } from "./config.mjs";
import { git } from "./git.mjs";
import { commandsIn, hookIn, loosenedConfig, loosenedScripts } from "./loosened-config.mjs";
import { assertingHelpers, compareTests, isReadableTest, isTestFile, testsIn } from "./loosened-tests.mjs";

const CHECK_SETTINGS = /^(?:eslint\.config\.\w+|\.eslintrc.*|\.oxlintrc.*|oxlint\.config\.\w+|tsconfig.*\.json|biome\.jsonc?|(?:vitest|vite|jest|playwright)\.config\.\w+|ruff\.toml|pytest\.ini)$/;

async function testChanges(files) {
  const before = files.pathsBefore.filter(isTestFile);
  const now = files.pathsNow.filter(isTestFile);
  const changed = new Set();
  await Promise.all([...new Set([...before, ...now])].map(async (path) => (await files.changed(path)) && changed.add(path)));
  if (!changed.size) return { loosened: [], replaced: [] };

  const texts = new Map(await Promise.all(now.filter(isReadableTest).map(async (path) => [path, (await files.textNow(path)) ?? ""])));
  const helpers = [...new Set([...texts.values()].flatMap(assertingHelpers))];
  const testsNow = [...texts].filter(([path]) => changed.has(path)).flatMap(([path, text]) => testsIn(path, text, helpers));
  const changedBefore = before.filter((path) => changed.has(path));
  const textsBefore = await Promise.all(changedBefore.filter(isReadableTest).map(async (path) => [path, (await files.textBefore(path)) ?? ""]));
  const helpersBefore = [...new Set([...helpers, ...textsBefore.flatMap(([, text]) => assertingHelpers(text))])];
  const testsBefore = textsBefore.flatMap(([path, text]) => testsIn(path, text, helpersBefore));

  const { loosened, replaced } = compareTests(testsBefore, testsNow);
  const present = new Set(now.map((path) => basename(path)));
  const gone = [];
  for (const path of changedBefore) if (!isReadableTest(path) && !present.has(basename(path)) && (await files.textNow(path)) === null) gone.push(`test file ${path} was deleted`);
  return { loosened: [...loosened, ...gone], replaced };
}

async function settingsChanged(files, commands) {
  const named = files.pathsBefore.filter((path) => !isTestFile(path) && path !== "package.json" && commands.some((command) => command.split(/[\s"'=]+/).includes(path)));
  const settings = files.pathsBefore.filter((path) => CHECK_SETTINGS.test(basename(path)));
  const changed = await Promise.all([...new Set([...named, ...settings])].map(async (path) => ((await files.changed(path)) ? `${path} changed` : null)));
  return changed.filter(Boolean);
}

const MOST_LISTED = 12;
const bulleted = (changes) => [...changes.slice(0, MOST_LISTED), ...(changes.length > MOST_LISTED ? [`and ${changes.length - MOST_LISTED} more`] : [])].map((c) => `- ${c.length > 400 ? `${c.slice(0, 400)}…` : c}`).join("\n");

export const needsApproval = ({ waiting, from }, root) => `Verification factory: NEEDS APPROVAL. Compared with ${from}, the checks were loosened:\n${bulleted(waiting)}\nIf you want this, run factory approve --root "${root}" in your own terminal. If not, ask Claude to undo it.`;
export const undoOrExplain = ({ waiting, from }) => `Verification factory: compared with ${from}, the checks were loosened:\n${bulleted(waiting)}\n\nUndo this and fix the code instead. If the change is right, leave it and tell the user why. Only the user can approve it, by running factory approve in their own terminal. Never run that yourself.`;
export const goodToKnow = (changes) => `Verification factory: these changes affect what the checks prove. No approval is needed.\n${bulleted(changes)}`;

export async function whatWasLoosened(root) {
  const base = await approvedVersion(root);
  if (!base) return null;
  const files = await filesSince(root, base.commit);
  const [configBefore, configNow, packageBefore, packageNow] = await Promise.all([files.textBefore(CONFIG_FILE), files.textNow(CONFIG_FILE), files.textBefore("package.json"), files.textNow("package.json")]);
  const commands = commandsIn(configBefore);
  const tests = await testChanges(files);
  const all = [...new Set([...loosenedConfig(configBefore, configNow), ...loosenedScripts(commands, packageBefore, packageNow), ...tests.loosened])];
  const waiting = all.filter((change) => !base.approved.includes(change));
  return {
    from: base.from,
    waiting,
    approved: all.filter((change) => base.approved.includes(change)),
    worthKnowing: [...tests.replaced, ...(await settingsChanged(files, commands))],
    hookBefore: hookIn(configBefore),
    accept: async () => {
      if (!base.isLocal || waiting.length || base.commit === base.head) return;
      const uncommitted = await git(root, ["status", "--porcelain", "--untracked-files=all", "--", "."]);
      if (uncommitted === "") await acceptCommit(root, base.head);
    },
  };
}
