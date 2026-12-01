import { basename, resolve } from "node:path";
import type { PolicyStore } from "./policy.js";

export type ShellMode = "advisory" | "off";

export interface ShellDecision {
  block: true;
  path: string;
  reason: string;
}

export interface Token {
  kind: "word" | "operator";
  value: string;
}

const BASH_FILE_COMMANDS = new Set([
  ".",
  "awk",
  "bat",
  "cat",
  "chmod",
  "chown",
  "cmp",
  "cp",
  "diff",
  "file",
  "grep",
  "head",
  "install",
  "less",
  "ln",
  "mkdir",
  "more",
  "mv",
  "od",
  "open",
  "readlink",
  "rg",
  "rm",
  "rmdir",
  "rsync",
  "scp",
  "sed",
  "source",
  "stat",
  "strings",
  "tail",
  "tee",
  "touch",
  "truncate",
  "view",
  "wc",
  "xxd",
]);

const POWERSHELL_FILE_COMMANDS = new Set([
  "add-content",
  "clear-content",
  "copy-item",
  "get-content",
  "get-item",
  "move-item",
  "remove-item",
  "rename-item",
  "set-content",
]);

export function lex(command: string): Token[] {
  const tokens: Token[] = [];
  let word = "";
  let quote: "'" | '"' | undefined;

  const flush = () => {
    if (word) tokens.push({ kind: "word", value: word });
    word = "";
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command.charAt(i);

    if (quote) {
      if (ch === quote) {
        quote = undefined;
      } else if (ch === "\\" && quote === '"' && i + 1 < command.length) {
        word += command[++i];
      } else {
        word += ch;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "\\" && i + 1 < command.length) {
      word += command[++i];
      continue;
    }
    if (/\s/.test(ch)) {
      flush();
      if (ch === "\n") tokens.push({ kind: "operator", value: ";" });
      continue;
    }

    if (";&|><".includes(ch)) {
      flush();
      const pair = command.slice(i, i + 2);
      if (["&&", "||", ">>", "<<"].includes(pair)) {
        tokens.push({ kind: "operator", value: pair });
        i++;
      } else {
        tokens.push({ kind: "operator", value: ch });
      }
      continue;
    }

    word += ch;
  }
  flush();
  return tokens;
}

function literalPath(token: string): boolean {
  if (!token || token === "-" || token.startsWith("-")) return false;
  return !/[`$*?{}]/.test(token);
}

export function commandIndex(words: string[]): number {
  let index = 0;
  while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index] ?? "")) index++;
  while (["command", "env", "sudo"].includes(words[index] ?? "")) {
    index++;
    while (words[index]?.startsWith("-")) index++;
  }
  return index;
}

function deniedLiteral(token: string, cwd: string, policy: PolicyStore): ShellDecision | undefined {
  if (!literalPath(token)) return;
  const decision = policy.decide(token, cwd);
  if (!decision.denied) return;
  const display = decision.relativePath ?? decision.absolutePath;
  return {
    block: true,
    path: display,
    reason:
      `Advisory shell check blocked literal path ${display}. ` +
      "Shell analysis is best-effort; use --agent-deny-shell off for an explicitly authorized command.",
  };
}

export function checkShellCommand(
  command: string | undefined,
  initialCwd: string,
  policy: PolicyStore,
  mode: ShellMode,
  shell: "bash" | "powershell" = "bash",
): ShellDecision | undefined {
  if (!command || mode === "off") return;

  const tokens = lex(command);
  let segment: Token[] = [];
  let cwd = initialCwd;

  const inspect = (): ShellDecision | undefined => {
    if (segment.length === 0) return;

    for (const [i, token] of segment.entries()) {
      if (token.kind !== "operator" || ![">", ">>", "<", "<<"].includes(token.value)) continue;
      const target = segment.slice(i + 1).find((token) => token.kind === "word");
      if (target) {
        const denied = deniedLiteral(target.value, cwd, policy);
        if (denied) return denied;
      }
    }

    const words = segment.filter((token) => token.kind === "word").map((token) => token.value);
    const index = commandIndex(words);
    const rawCommand = words[index];
    if (!rawCommand) return;
    const commandName = basename(rawCommand).toLowerCase();

    const cdTarget = words[index + 1] ?? "";
    if (commandName === "cd" && literalPath(cdTarget)) {
      const denied = deniedLiteral(cdTarget, cwd, policy);
      if (denied) return denied;
      cwd = resolve(cwd, cdTarget);
      return;
    }

    const commands = shell === "powershell" ? POWERSHELL_FILE_COMMANDS : BASH_FILE_COMMANDS;
    if (!commands.has(commandName)) return;

    for (const argument of words.slice(index + 1)) {
      const denied = deniedLiteral(argument, cwd, policy);
      if (denied) return denied;
    }
  };

  for (const token of tokens) {
    if (token.kind === "operator" && [";", "&&", "||", "|"].includes(token.value)) {
      const decision = inspect();
      if (decision) return decision;
      segment = [];
    } else {
      segment.push(token);
    }
  }
  return inspect();
}

export function parseShellMode(value: unknown): ShellMode {
  return value === "off" ? "off" : "advisory";
}
