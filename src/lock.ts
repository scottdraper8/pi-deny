import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { commandIndex, lex, type Token } from "./shell.js";

export const LOCKED_CONFIG_NAME = ".agent-deny";

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;
const WRITE_ANY_ARG = new Set([
  "rm",
  "unlink",
  "trash",
  "mv",
  "tee",
  "truncate",
  "touch",
  "chmod",
  "chown",
  "chflags",
  "xattr",
]);
const WRITE_LAST_ARG = new Set(["cp", "install", "ln", "rsync", "scp", "ditto"]);
const GIT_WRITES = new Set(["rm", "mv", "checkout", "restore", "reset", "clean"]);
const REDIRECTS = new Set([">", ">>"]);

function pathKey(value: string): string {
  const normalized = value.replace(/\\/g, "/");
  if (process.platform === "win32" || process.platform === "darwin")
    return normalized.toLowerCase();
  return normalized;
}

export function expandHome(rawPath: string): string {
  if (rawPath === "~") return homedir();
  if (rawPath.startsWith("~/")) return join(homedir(), rawPath.slice(2));
  return rawPath;
}

function canonicalize(target: string): string {
  let current = target;
  const missing: string[] = [];
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) return target;
    missing.unshift(basename(current));
    current = parent;
  }
  try {
    return resolve(realpathSync(current), ...missing);
  } catch {
    return target;
  }
}

export function normalizeToolPath(rawPath: string): string {
  const spaced = rawPath.replace(UNICODE_SPACES, " ");
  const expanded = expandHome(spaced.startsWith("@") ? spaced.slice(1) : spaced);
  if (!expanded.startsWith("file://")) return expanded;
  try {
    return fileURLToPath(expanded);
  } catch {
    return expanded;
  }
}

export function isLockedConfigPath(rawPath: string, repoRoot: string, cwd = repoRoot): boolean {
  if (!rawPath || !repoRoot) return false;
  const expanded = normalizeToolPath(rawPath);
  if (!expanded) return false;
  const base = canonicalize(resolve(cwd || repoRoot));
  const target = canonicalize(isAbsolute(expanded) ? resolve(expanded) : resolve(base, expanded));
  const config = canonicalize(resolve(repoRoot, LOCKED_CONFIG_NAME));
  if (pathKey(target) === pathKey(config)) return true;
  try {
    return pathKey(realpathSync(target)) === pathKey(config);
  } catch {
    return false;
  }
}

function words(segment: Token[]): string[] {
  return segment.filter((token) => token.kind === "word").map((token) => token.value);
}

export function commandMutatesLockedConfig(
  command: string,
  repoRoot: string,
  cwd = repoRoot,
): boolean {
  let currentCwd = cwd;
  let segment: Token[] = [];
  const targets = (token: string | undefined) =>
    !!token && isLockedConfigPath(token, repoRoot, currentCwd);

  const inspect = (): boolean => {
    for (const [i, token] of segment.entries()) {
      if (token.kind !== "operator" || !REDIRECTS.has(token.value)) continue;
      const next = segment.slice(i + 1).find((candidate) => candidate.kind === "word");
      if (next && targets(next.value)) return true;
    }
    const all = words(segment);
    const index = commandIndex(all);
    const name = all[index] ? basename(all[index]).toLowerCase() : "";
    const args = all.slice(index + 1);
    const positional = args.filter((arg) => !arg.startsWith("-"));
    if (!name) return false;
    if (name === "cd") {
      const destination = positional[0];
      if (destination && !/[`$*?{}]/.test(destination))
        currentCwd = resolve(currentCwd, expandHome(destination));
      return false;
    }
    if (WRITE_ANY_ARG.has(name) && positional.some(targets)) return true;
    if (WRITE_LAST_ARG.has(name)) {
      if (targets(positional[positional.length - 1])) return true;
      const targetDirFlag = args.findIndex((arg) => arg === "-t" || arg === "--target-directory");
      const targetDir =
        targetDirFlag >= 0
          ? args[targetDirFlag + 1]
          : args.find((arg) => arg.startsWith("--target-directory="))?.split("=")[1];
      if (
        targetDir &&
        positional.some(
          (source) =>
            basename(source) === LOCKED_CONFIG_NAME && targets(join(targetDir, LOCKED_CONFIG_NAME)),
        )
      )
        return true;
    }
    if (
      (name === "sed" || name === "perl") &&
      args.some((arg) => /^-[A-Za-z]*i/.test(arg) || arg.startsWith("--in-place"))
    ) {
      if (positional.some(targets)) return true;
    }
    if (name === "dd" && args.some((arg) => arg.startsWith("of=") && targets(arg.slice(3))))
      return true;
    if (name === "git") {
      const sub = positional[0];
      if (sub && GIT_WRITES.has(sub) && positional.slice(1).some(targets)) return true;
    }
    return false;
  };

  for (const token of lex(command.replace(/>\|/g, ">").replace(/>&(?!\s*[0-9-])/g, ">"))) {
    if (token.kind === "operator" && [";", "&&", "||", "|", "&"].includes(token.value)) {
      if (inspect()) return true;
      segment = [];
    } else {
      segment.push(token);
    }
  }
  return inspect();
}
