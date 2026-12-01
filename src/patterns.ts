export interface Pattern {
  raw: string;
  line: number;
  negated: boolean;
  directoryOnly: boolean;
  anchored: boolean;
  regex: RegExp;
  selfRegex: RegExp;
}

export interface PathDecision {
  denied: boolean;
  pattern?: Pattern | undefined;
}

function escapeRegex(ch: string): string {
  return ".(){}+^$|\\".includes(ch) ? `\\${ch}` : ch;
}

function globToRegexSource(glob: string): string {
  let regex = "";
  let i = 0;

  while (i < glob.length) {
    const ch = glob.charAt(i);

    if (ch === "*") {
      if (glob[i + 1] === "*") {
        i += 2;
        if (glob[i] === "/") {
          regex += "(?:.*/)?";
          i++;
        } else {
          regex += ".*";
        }
      } else {
        regex += "[^/]*";
        i++;
      }
      continue;
    }

    if (ch === "?") {
      regex += "[^/]";
      i++;
      continue;
    }

    if (ch === "[") {
      const close = glob.indexOf("]", i + 1);
      if (close !== -1) {
        let body = glob.slice(i + 1, close);
        if (body.startsWith("!")) body = `^${body.slice(1)}`;
        try {
          new RegExp(`[${body}]`);
          regex += `[${body}]`;
          i = close + 1;
          continue;
        } catch {}
      }
      regex += "\\[";
      i++;
      continue;
    }

    if (ch === "\\" && i + 1 < glob.length) {
      regex += escapeRegex(glob.charAt(i + 1));
      i += 2;
      continue;
    }

    regex += escapeRegex(ch);
    i++;
  }

  return regex;
}

export function normalizePath(filePath: string): string {
  let normalized = filePath.replace(/\\/g, "/");
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  normalized = normalized.replace(/\/{2,}/g, "/");
  if (normalized.length > 1 && normalized.endsWith("/")) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

export function parsePatterns(raw: string): Pattern[] {
  const patterns: Pattern[] = [];

  raw.split(/\r?\n/).forEach((sourceLine, index) => {
    let line = sourceLine.trim();
    if (!line || line.startsWith("#")) return;

    const rawLine = line;
    let negated = false;

    if (line.startsWith("\\#") || line.startsWith("\\!")) {
      line = line.slice(1);
    } else if (line.startsWith("!")) {
      negated = true;
      line = line.slice(1);
    }

    if (!line) return;

    const directoryOnly = line.endsWith("/");
    if (directoryOnly) line = line.slice(0, -1);
    if (!line) return;

    const anchored = line.startsWith("/") || line.includes("/");
    if (line.startsWith("/")) line = line.slice(1);

    const body = globToRegexSource(line);
    const prefix = anchored ? "^" : "(?:^|/)";
    const suffix = "(?:/.*)?$";

    patterns.push({
      raw: rawLine,
      line: index + 1,
      negated,
      directoryOnly,
      anchored,
      regex: new RegExp(`${prefix}${body}${suffix}`),
      selfRegex: new RegExp(`${prefix}${body}$`),
    });
  });

  return patterns;
}

export function decidePath(
  filePath: string,
  patterns: Pattern[],
  options: { isDirectory?: boolean } = {},
): PathDecision {
  const normalized = normalizePath(filePath);
  let matching: Pattern | undefined;

  for (const pattern of patterns) {
    if (!pattern.regex.test(normalized)) continue;
    if (
      pattern.directoryOnly &&
      pattern.selfRegex.test(normalized) &&
      options.isDirectory === false
    ) {
      continue;
    }
    matching = pattern;
  }

  return { denied: matching ? !matching.negated : false, pattern: matching };
}
