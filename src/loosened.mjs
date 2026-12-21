import { basename, extname } from "node:path";
import { acceptCommit, approvedVersion, changedBetween, filesSince, remember } from "./approved.mjs";
import { CONFIG_FILE } from "./config.mjs";
import { git } from "./git.mjs";
import { commandsIn, hookIn, loosenedConfig, loosenedScripts, packagesIn, scriptsUsed } from "./loosened-config.mjs";
import { assertingHelpers, compareTests, isOtherTest, isReadableTest, isTestFile, testsIn } from "./loosened-tests.mjs";

const CHECK_SETTINGS = /^(?:eslint\.config\.\w+|\.eslintrc.*|\.eslintignore|\.oxlintrc.*|oxlint\.config\.\w+|tsconfig.*\.json|biome\.jsonc?|(?:vitest|vite|jest|playwright|ava|cypress)\.config\.\w+|vitest\.workspace\.\w+|\.mocharc.*|\.taprc|\.nycrc.*|\.c8rc.*|ruff\.toml|\.ruff\.toml|mypy\.ini|pytest\.ini|tox\.ini)$/;
const SETTINGS_IN_PACKAGE = ["jest", "mocha", "ava", "vitest", "tap", "nyc", "c8", "eslintConfig", "eslintIgnore"];
const TOOL_SECTION = /^\[tool\.(?:pytest|ruff|mypy|coverage|pyright)[^]*?(?=^\[(?!tool\.(?:pytest|ruff|mypy|coverage|pyright))|(?![^]))/gm;
const RUNS_TESTS = /--test\b|\b(?:jest|vitest|mocha|ava|tap|tape|jasmine|playwright|cypress|borp|uvu|bun test|deno test)\b/;
const RUNS_THE_TEST_FOLDER = /\bnode\b.*--test\b/;
const FOUND_BY_NAME = /[._-](?:test|spec)\.\w+$|(?:^|\/)(?:test\.\w+|test-[^/]+|__tests__\/.*)$/;

const globPattern = (glob) => {
  const escaped = glob.replace(/^\.\//, "").replace(/[.+^$()|\\]/g, "\\$&");
  const pattern = escaped.replace(/\{([^}]*)\}/g, (_, options) => `(?:${options.replace(/,/g, "|")})`).replace(/\*\*\/|\*\*|\*|\?/g, (star) => ({ "**/": "(?:.*/)?", "**": ".*", "*": "[^/]*" })[star] ?? "[^/]");
  return new RegExp(`^${pattern}$`);
};

function whatIsRun(commands) {
  const runners = commands.filter((command) => RUNS_TESTS.test(command));
  const globs = runners.flatMap((command) => command.split(/[\s"']+/).filter((word) => /[*]/.test(word) && word.includes(".")).map(globPattern));
  const runsTheFolder = runners.some((command) => RUNS_THE_TEST_FOLDER.test(command));
  if (globs.length) return (path) => globs.some((glob) => glob.test(path));
  return (path) => FOUND_BY_NAME.test(path) || (runsTheFolder && /(?:^|\/)test\//.test(path));
}

async function otherTestsGone(files, now) {
  const gone = files.pathsBefore.filter((path) => isOtherTest(path) && !now.has(path));
  const added = files.pathsNow.filter((path) => isOtherTest(path) && !files.isOld(path));
  const linesIn = (text) => new Set((text ?? "").split("\n").map((line) => line.trim()).filter((line) => line.length > 3));
  const addedLines = await Promise.all(added.map(async (path) => ({ path, lines: linesIn(await files.textNow(path)) })));
  const lost = await Promise.all(
    gone.map(async (path) => {
      const lines = linesIn(await files.textBefore(path));
      const isMoved = addedLines.some((file) => extname(file.path) === extname(path) && [...lines].filter((line) => file.lines.has(line)).length >= lines.size / 2);
      return isMoved ? null : `test file ${path} was deleted`;
    }),
  );
  return lost.filter(Boolean);
}

async function testChanges(files, commands) {
  const readable = (paths) => paths.filter((path) => isTestFile(path) && isReadableTest(path));
  const [before, now] = [readable(files.pathsBefore), readable(files.pathsNow)];
  const gone = await otherTestsGone(files, new Set(files.pathsNow));
  const changed = new Set();
  await Promise.all([...new Set([...before, ...now])].map(async (path) => (await files.changed(path)) && changed.add(path)));
  if (!changed.size) return { loosened: gone, replaced: [] };

  const texts = new Map(await Promise.all(now.map(async (path) => [path, (await files.textNow(path)) ?? ""])));
  const helpers = [...new Set([...texts].flatMap(([path, text]) => assertingHelpers(text, path)))];
  const testsNow = [...texts].filter(([path]) => changed.has(path)).flatMap(([path, text]) => testsIn(path, text, helpers));
  const textsBefore = await Promise.all(before.filter((path) => changed.has(path)).map(async (path) => [path, (await files.textBefore(path)) ?? ""]));
  const helpersBefore = [...new Set([...helpers, ...textsBefore.flatMap(([path, text]) => assertingHelpers(text, path))])];
  const testsBefore = textsBefore.flatMap(([path, text]) => testsIn(path, text, helpersBefore));
  const { loosened, replaced } = compareTests(testsBefore, testsNow, whatIsRun(commands));
  return { loosened: [...loosened, ...gone], replaced };
}

function settingsInside(path, text) {
  if (text === null) return "";
  if (basename(path) === "pyproject.toml") return (text.match(TOOL_SECTION) ?? []).join("");
  try {
    const all = JSON.parse(text);
    return JSON.stringify(SETTINGS_IN_PACKAGE.map((key) => all?.[key]));
  } catch (e) {
    if (e instanceof SyntaxError) return "";
    throw e;
  }
}

const wordsIn = (command) => command.split(/[\s"'=]+/).map((word) => word.replace(/^\.\//, ""));

async function settingsChanged(files, commands) {
  const named = new Set(commands.flatMap(wordsIn));
  const paths = [...new Set([...files.pathsBefore, ...files.pathsNow])];
  const whole = paths.filter((path) => CHECK_SETTINGS.test(basename(path)) || (named.has(path) && files.isOld(path) && !isTestFile(path) && basename(path) !== "package.json"));
  const partly = paths.filter((path) => ["package.json", "pyproject.toml"].includes(basename(path)));
  const present = new Set(files.pathsNow);
  const news = await Promise.all([
    ...whole.map(async (path) => (await files.changed(path)) && `${path} ${!files.isOld(path) ? "was added" : present.has(path) ? "changed" : "was deleted"}`),
    ...partly.map(async (path) => (await files.changed(path)) && settingsInside(path, await files.textBefore(path)) !== settingsInside(path, await files.textNow(path)) && `the test or lint settings in ${path} changed`),
  ]);
  return news.filter(Boolean);
}

async function emptiedPrograms(files, commands) {
  const programs = [...new Set(commands.flatMap(wordsIn))].filter((path) => files.isOld(path) && !isTestFile(path) && /\.\w+$/.test(path) && !path.endsWith(".json"));
  const found = await Promise.all(programs.map(async (path) => !(await files.textNow(path))?.trim() && (await files.textBefore(path))?.trim() && `${path}, which a check runs, is now empty or gone`));
  return found.filter(Boolean);
}

const MOST_LISTED = 12;
const bulleted = (changes) => [...changes.slice(0, MOST_LISTED), ...(changes.length > MOST_LISTED ? [`and ${changes.length - MOST_LISTED} more`] : [])].map((c) => `- ${c.length > 400 ? `${c.slice(0, 400)}…` : c}`).join("\n");

export const needsApproval = ({ waiting, from }, root) => `Verification factory: NEEDS APPROVAL. Compared with ${from}, the checks were loosened:\n${bulleted(waiting)}\nIf you want this, run factory approve --root "${root}" in your own terminal. If not, ask Claude to undo it.`;
export const undoOrExplain = ({ waiting, from }) => `Verification factory: compared with ${from}, the checks were loosened:\n${bulleted(waiting)}\n\nUndo this and fix the code instead. If the change is right, leave it and tell the user why. Only the user can approve it, by running factory approve in their own terminal. Never run that yourself.`;
export const goodToKnow = (changes) => `Verification factory: these changes affect what the checks prove. No approval is needed.\n${bulleted(changes)}`;

const mattersToChecks = (path) => isTestFile(path) || isOtherTest(path) || [CONFIG_FILE, "package.json"].includes(basename(path));

async function hasUncommittedChecks(root) {
  const status = await git(root, ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--", "."]);
  return status === null || status.split("\0").some((entry) => mattersToChecks(entry.slice(3)));
}

async function stillApproved(root, base, configChanges) {
  if (!base.approved.length || !base.approvedAt || base.approvedAt === base.commit) return base.approved;
  const moved = await changedBetween(root, base.approvedAt, base.commit);
  if (moved === null) return [];
  return base.approved.filter((change) => (configChanges.includes(change) ? !moved.includes(CONFIG_FILE) : !moved.some((path) => change.includes(path))));
}

export async function whatWasLoosened(root, checkout) {
  const base = await approvedVersion(root, checkout);
  if (!base) return null;
  const files = await filesSince(root, base.commit);
  const packageFiles = files.pathsBefore.filter((path) => basename(path) === "package.json");
  const readAll = (paths, read) => Promise.all(paths.map(async (path) => [path, await read(path)]));
  const [configBefore, configNow, packagesBefore, packagesNow] = await Promise.all([files.textBefore(CONFIG_FILE), files.textNow(CONFIG_FILE), readAll(packageFiles, files.textBefore), readAll(packageFiles, files.textNow)]);
  const scripts = scriptsUsed(commandsIn(configBefore), packagesIn(packagesBefore));
  const commands = [...commandsIn(configBefore), ...scripts.map((script) => script.run)];
  const tests = await testChanges(files, commands);
  const configChanges = loosenedConfig(configBefore, configNow);
  const lost = base.lost ? [`the version you last approved (${base.lost.slice(0, 7)}) is gone from git, so whether the checks were loosened since can't be told`] : [];
  const all = [...new Set([...lost, ...configChanges, ...loosenedScripts(scripts, packagesIn(packagesNow)), ...(await emptiedPrograms(files, commands)), ...tests.loosened])];
  const approved = (await stillApproved(root, base, configChanges)).filter((change) => all.includes(change));
  const waiting = all.filter((change) => !approved.includes(change));
  if (approved.length !== base.approved.length || (base.isUnrecorded && !base.lost)) await remember(base, approved);
  return {
    from: base.from,
    waiting,
    approved,
    worthKnowing: [...tests.replaced, ...(await settingsChanged(files, commands))],
    hookBefore: hookIn(configBefore),
    accept: async () => {
      if (!base.isLocal || waiting.length || base.commit === base.head || (await hasUncommittedChecks(root))) return;
      await acceptCommit(base);
    },
  };
}
