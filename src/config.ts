// Project configuration: ai-devflow.yaml, one per project repository.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";

const ModelRef = z.object({
  provider: z.string(),
  model: z.string(),
  fallback: z.array(z.string()).default([]), // "providerName/model"
});

export const AGENT_NAMES = [
  "RequirementAgent",
  "PlanningAgent",
  "CodingAgent",
  "TestingAgent",
  "ReviewAgent",
  "DebugAgent",
] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

export const ProjectConfigSchema = z.object({
  project_name: z.string().min(1),
  language: z.enum(["typescript", "csharp", "python"]),
  framework: z.string().default("none"),
  repository: z.string().optional(),
  build_command: z.string().optional(),
  test_command: z.string(),
  lint_command: z.string().optional(),
  typecheck_command: z.string().optional(),
  architecture_rules: z.array(z.string()).default([]),
  security_rules: z.array(z.string()).default([]),
  project_context: z
    .object({
      docs: z.array(z.string()).default([]),
      summary: z.string().optional(),
    })
    .default({}),
  workflow_settings: z
    .object({
      max_retries: z.number().int().min(0).max(5).default(2),
      require_plan_approval: z.boolean().default(true),
      require_merge_approval: z.literal(true).default(true), // guardrail: cannot be disabled
      allowed_paths: z.array(z.string()).default(["src/**", "test/**", "tests/**"]),
      denied_paths: z.array(z.string()).default([]),
      command_timeout_sec: z.number().int().positive().default(120),
    })
    .default({}),
  llm: z
    .object({
      default: ModelRef.optional(),
      agents: z.record(z.string(), ModelRef).default({}),
    })
    .default({}),
});
export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;
export type ModelSelection = z.infer<typeof ModelRef>;

export const CONFIG_FILE = "ai-devflow.yaml";

export function loadProjectConfig(repoPath: string): ProjectConfig {
  const file = join(repoPath, CONFIG_FILE);
  if (!existsSync(file)) throw new Error(`${CONFIG_FILE} not found in ${repoPath}`);
  return parseProjectConfig(readFileSync(file, "utf8"));
}

export function parseProjectConfig(text: string): ProjectConfig {
  const result = ProjectConfigSchema.safeParse(parse(text));
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new Error(`Invalid ${CONFIG_FILE}:\n  ${issues.join("\n  ")}`);
  }
  return result.data;
}
