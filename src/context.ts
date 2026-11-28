// Context manager: builds project-specific context (docs, rules, file tree, source) for agents.
import { git, readWs } from "./sandbox.ts";
import type { ProjectConfig } from "./config.ts";
import { checkPath, ALWAYS_DENIED, globToRegExp } from "./guardrails.ts";

const SOURCE_BUDGET = 80_000; // chars of source code included per prompt

export function buildContext(ws: string, cfg: ProjectConfig, focusFiles: string[] = []): string {
  const files = git(ws, "ls-files").split("\n").filter(Boolean);
  const visible = files.filter((f) => !ALWAYS_DENIED.some((g) => globToRegExp(g).test(f)));
  const parts: string[] = [
    `# Project: ${cfg.project_name}`,
    `Language: ${cfg.language} | Framework: ${cfg.framework}`,
    cfg.project_context.summary ? `Summary: ${cfg.project_context.summary}` : "",
    `## Architecture rules\n${cfg.architecture_rules.map((r) => `- ${r}`).join("\n") || "- (none)"}`,
    `## Security rules\n${cfg.security_rules.map((r) => `- ${r}`).join("\n") || "- (none)"}`,
    `## Writable paths\n${cfg.workflow_settings.allowed_paths.join(", ")}`,
    `## File tree\n${visible.slice(0, 400).join("\n")}`,
  ];
  for (const doc of cfg.project_context.docs) {
    const text = readWs(ws, doc);
    if (text) parts.push(`## Doc: ${doc}\n${text.slice(0, 10_000)}`);
  }
  // Focus files first, then other writable source files, until the budget is spent.
  const policy = cfg.workflow_settings;
  const candidates = [...new Set([...focusFiles, ...visible.filter((f) => checkPath(f, policy).ok)])];
  let budget = SOURCE_BUDGET;
  const src: string[] = [];
  for (const f of candidates) {
    const text = readWs(ws, f);
    if (text === undefined || text.length > budget) continue;
    budget -= text.length;
    src.push(`### ${f}\n\`\`\`\n${text}\n\`\`\``);
  }
  parts.push(`## Source files\n${src.join("\n\n")}`);
  return parts.filter(Boolean).join("\n\n");
}
