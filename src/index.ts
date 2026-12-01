import type {
  ExtensionAPI,
  ExtensionContext,
  ToolCallEvent,
} from "@earendil-works/pi-coding-agent";
import { commandMutatesLockedConfig, isLockedConfigPath } from "./lock.js";
import { PolicyStore } from "./policy.js";
import type { ShellMode } from "./shell.js";
import { checkShellCommand, parseShellMode } from "./shell.js";

const PATH_TOOLS = new Set(["read", "write", "edit", "grep", "find", "ls"]);
const WRITE_TOOLS = new Set(["write", "edit"]);
const READ_TOOLS = new Set(["read", "grep", "find", "ls"]);

function describeBlock(toolName: string, decision: ReturnType<PolicyStore["decide"]>): string {
  const path = decision.relativePath ?? decision.absolutePath;
  const rule = decision.pattern
    ? `rule ${decision.pattern.raw} on line ${decision.pattern.line}`
    : "an agent-deny rule";
  return `Blocked: ${toolName} on ${path} matches ${rule}.`;
}

export default function agentDeny(pi: ExtensionAPI): void {
  let policy: PolicyStore | undefined;
  let shellMode: ShellMode = "advisory";

  pi.registerFlag("agent-deny-shell", {
    type: "string",
    default: "advisory",
    description: "Shell path inspection: advisory (default) or off",
  });

  const refresh = (): boolean => policy?.reload() ?? false;

  const lockedConfigBlock = (ctx: ExtensionContext) => {
    ctx.ui.notify("agent-deny: blocked write to .agent-deny", "warning");
    return {
      block: true as const,
      reason:
        "Blocked: repository-root .agent-deny cannot be created, modified, or deleted. A deny pattern cannot remove that lock.",
    };
  };

  pi.on("session_start", async (_event, ctx) => {
    policy = new PolicyStore(ctx.cwd);
    const configuredMode = pi.getFlag("agent-deny-shell");
    shellMode = parseShellMode(configuredMode);
    if (configuredMode !== undefined && configuredMode !== "advisory" && configuredMode !== "off") {
      ctx.ui.notify(
        `agent-deny: unknown shell mode '${configuredMode}', using advisory`,
        "warning",
      );
    }
    ctx.ui.notify(
      `agent-deny: ${policy.policy.patterns.length} pattern(s) from ${policy.policy.source}; shell ${shellMode}`,
      "info",
    );
  });

  pi.on("tool_call", async (event: ToolCallEvent, ctx: ExtensionContext) => {
    if (!policy) return;
    refresh();

    const toolName = event.toolName.toLowerCase();
    const input = event.input as Record<string, unknown>;

    if (toolName === "bash" || toolName === "powershell") {
      const command = typeof input.command === "string" ? input.command : undefined;
      if (command && commandMutatesLockedConfig(command, policy.repoRoot, ctx.cwd)) {
        return lockedConfigBlock(ctx);
      }
      const decision = checkShellCommand(
        command,
        ctx.cwd,
        policy,
        shellMode,
        toolName === "powershell" ? "powershell" : "bash",
      );
      if (decision) {
        ctx.ui.notify(`agent-deny advisory: blocked ${decision.path}`, "warning");
        return { block: true, reason: decision.reason };
      }
      return;
    }

    if (!PATH_TOOLS.has(toolName)) return;
    const candidate = input.path ?? input.file_path;
    if (typeof candidate !== "string" || !candidate) return;
    if (isLockedConfigPath(candidate, policy.repoRoot, ctx.cwd)) {
      if (WRITE_TOOLS.has(toolName)) return lockedConfigBlock(ctx);
      if (READ_TOOLS.has(toolName)) return;
    }

    const decision = policy.decide(candidate, ctx.cwd);
    if (!decision.denied) return;

    const reason = describeBlock(toolName, decision);
    ctx.ui.notify(`agent-deny: ${reason}`, "warning");
    return { block: true, reason };
  });

  pi.on("before_agent_start", async (event) => {
    if (!policy) return;
    refresh();

    const denied = policy.policy.patterns.filter((pattern) => !pattern.negated);
    const allowed = policy.policy.patterns.filter((pattern) => pattern.negated);
    const sourceDescription =
      policy.policy.source === ".agent-deny"
        ? ".agent-deny overrides .gitignore"
        : policy.policy.source === ".gitignore"
          ? ".gitignore is the fallback because .agent-deny is absent"
          : "built-in defaults apply because .agent-deny and .gitignore are absent";
    const lines = [
      "# Agent Deny — Project Path Policy",
      "",
      `Policy source: ${policy.policy.source}; ${sourceDescription}.`,
      "Do not access project paths matched by these deny rules:",
      ...denied.map((pattern) => `- ${pattern.raw}`),
    ];

    if (allowed.length) {
      lines.push(
        "",
        "These later exception rules explicitly re-allow matching paths:",
        ...allowed.map((pattern) => `- ${pattern.raw}`),
      );
    }

    lines.push(
      "",
      shellMode === "advisory"
        ? "Shell inspection is advisory and best-effort; it is not an OS sandbox or complete security boundary."
        : "Shell inspection is off. Direct read, write, edit, and ls calls still enforce this policy.",
      "grep and find only check the directory they are given, so search results can include denied files. Do not open denied files that a search lists.",
      "The repository-root file .agent-deny may be read. Do not create, modify, rename, or delete it. A deny pattern cannot remove that lock.",
    );

    event.systemPromptOptions.sections["agent-deny"] = lines.slice(2).join("\n");
  });

  pi.registerCommand("agent-deny", {
    description: "Show, reload, check, or change the active agent-deny policy",
    handler: async (args, ctx) => {
      if (!policy) {
        ctx.ui.notify("agent-deny: policy is not initialized", "error");
        return;
      }

      const [action = "status", ...rest] = args.trim().split(/\s+/).filter(Boolean);
      if (action === "reload") {
        policy.reload();
        ctx.ui.notify(
          `agent-deny: reloaded ${policy.policy.patterns.length} pattern(s) from ${policy.policy.source}`,
          "info",
        );
        return;
      }

      if (action === "check") {
        const path = rest.join(" ");
        if (!path) {
          ctx.ui.notify("Usage: /agent-deny check PATH", "warning");
          return;
        }
        policy.reload();
        const decision = policy.decide(path, ctx.cwd);
        const location = decision.relativePath ?? decision.absolutePath;
        const rule = decision.pattern
          ? `${decision.pattern.raw} (line ${decision.pattern.line})`
          : "none";
        ctx.ui.setEditorText(
          [
            "**Agent Deny Check**",
            "",
            `Path: \`${location}\``,
            `Decision: **${decision.denied ? "DENY" : "ALLOW"}**`,
            `Matching rule: \`${rule}\``,
            `Outside repository: ${decision.outsideRepository ? "yes" : "no"}`,
          ].join("\n"),
        );
        return;
      }

      if (action === "mode") {
        const requested = rest[0];
        if (requested !== "advisory" && requested !== "off") {
          ctx.ui.notify("Usage: /agent-deny mode advisory|off", "warning");
          return;
        }
        shellMode = requested;
        ctx.ui.notify(`agent-deny: shell mode is now ${shellMode} for this session`, "info");
        return;
      }

      if (action !== "status") {
        ctx.ui.notify("Usage: /agent-deny [status|reload|check PATH|mode advisory|off]", "warning");
        return;
      }

      policy.reload();
      const lines = [
        "**Agent Deny Configuration**",
        "",
        `Source: \`${policy.policy.source}\``,
        `Patterns: ${policy.policy.patterns.length}`,
        `Repository root: \`${policy.repoRoot}\``,
        `Shell mode: \`${shellMode}\``,
        `Git ignore policy: \`${policy.policy.source === ".gitignore" ? "active fallback" : policy.policy.source === ".agent-deny" ? "overridden" : "not present"}\``,
        "",
        "**Active rules:**",
        ...policy.policy.patterns.map((pattern) => `- ${pattern.raw}`),
      ];
      ctx.ui.setEditorText(lines.join("\n"));
    },
  });
}
