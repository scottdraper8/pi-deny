import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DEFAULT_PATTERNS } from "./defaults.js";
import { normalizeToolPath } from "./lock.js";
import type { PathDecision, Pattern } from "./patterns.js";
import { decidePath, parsePatterns } from "./patterns.js";

export interface LoadedPolicy {
  patterns: Pattern[];
  raw: string;
  source: ".agent-deny" | ".gitignore" | "built-in defaults";
}

export interface FileDecision extends PathDecision {
  absolutePath: string;
  relativePath?: string;
  outsideRepository: boolean;
}

export function findRepoRoot(cwd: string): string {
  let directory = resolve(cwd);
  for (;;) {
    if (existsSync(join(directory, ".git"))) return directory;
    const parent = dirname(directory);
    if (parent === directory) return resolve(cwd);
    directory = parent;
  }
}

export function loadPolicy(repoRoot: string): LoadedPolicy {
  const policyPath = join(repoRoot, ".agent-deny");
  if (existsSync(policyPath)) {
    const raw = readFileSync(policyPath, "utf-8");
    return { patterns: parsePatterns(raw), raw, source: ".agent-deny" };
  }

  const gitignorePath = join(repoRoot, ".gitignore");
  if (existsSync(gitignorePath)) {
    const raw = readFileSync(gitignorePath, "utf-8");
    return { patterns: parsePatterns(raw), raw, source: ".gitignore" };
  }

  return {
    patterns: parsePatterns(DEFAULT_PATTERNS),
    raw: DEFAULT_PATTERNS,
    source: "built-in defaults",
  };
}

function isInside(root: string, target: string): { inside: boolean; relativePath: string } {
  const relativePath = relative(root, target).replace(/\\/g, "/");
  const outside =
    relativePath === ".." || relativePath.startsWith("../") || isAbsolute(relativePath);
  return { inside: !outside, relativePath };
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

  return resolve(realpathSync(current), ...missing);
}

export class PolicyStore {
  readonly repoRoot: string;
  private loaded: LoadedPolicy;

  constructor(cwd: string) {
    this.repoRoot = realpathSync(findRepoRoot(cwd));
    this.loaded = loadPolicy(this.repoRoot);
  }

  get policy(): LoadedPolicy {
    return this.loaded;
  }

  reload(): boolean {
    const next = loadPolicy(this.repoRoot);
    const changed = next.source !== this.loaded.source || next.raw !== this.loaded.raw;
    if (changed) this.loaded = next;
    return changed;
  }

  decide(rawPath: string, cwd: string): FileDecision {
    const normalizedInput = normalizeToolPath(rawPath);
    const absolutePath = isAbsolute(normalizedInput)
      ? resolve(normalizedInput)
      : resolve(cwd, normalizedInput);

    const lexical = isInside(this.repoRoot, absolutePath);
    if (lexical.inside) {
      const decision = decidePath(lexical.relativePath, this.loaded.patterns, {
        isDirectory: existsSync(absolutePath) ? statSync(absolutePath).isDirectory() : false,
      });
      if (decision.denied) {
        return {
          ...decision,
          absolutePath,
          relativePath: lexical.relativePath,
          outsideRepository: false,
        };
      }
    }

    const canonicalPath = canonicalize(absolutePath);
    const canonical = isInside(this.repoRoot, canonicalPath);
    if (canonical.inside) {
      const decision = decidePath(canonical.relativePath, this.loaded.patterns, {
        isDirectory: existsSync(canonicalPath) ? statSync(canonicalPath).isDirectory() : false,
      });
      return {
        ...decision,
        absolutePath,
        relativePath: canonical.relativePath,
        outsideRepository: false,
      };
    }

    return { denied: false, absolutePath, outsideRepository: true };
  }
}
