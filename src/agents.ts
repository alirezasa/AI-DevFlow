// The six reusable agents. Each has a role prompt and a strict output contract (zod).
import { z } from "zod";
import type { AgentName, ModelSelection } from "./config.ts";
import { callLLM, type LLMCallResult } from "./providers/registry.ts";

const FileChange = z.object({
  path: z.string(),
  action: z.enum(["create", "update", "delete"]),
  content: z.string().optional(),
});
export type FileChange = z.infer<typeof FileChange>;

export const AgentSchemas = {
  RequirementAgent: z.object({
    user_story: z.string(),
    acceptance_criteria: z.array(z.string()).min(1),
    assumptions: z.array(z.string()).default([]),
    open_questions: z.array(z.string()).default([]),
  }),
  PlanningAgent: z.object({
    tasks: z
      .array(
        z.object({
          id: z.string(),
          title: z.string(),
          description: z.string(),
          files: z.array(z.string()).default([]),
          depends_on: z.array(z.string()).default([]),
        }),
      )
      .min(1),
  }),
  CodingAgent: z.object({ summary: z.string(), changes: z.array(FileChange) }),
  TestingAgent: z.object({ summary: z.string(), changes: z.array(FileChange) }),
  ReviewAgent: z.object({
    verdict: z.enum(["approve", "request_changes"]),
    score: z.number().min(0).max(10),
    issues: z
      .array(
        z.object({
          severity: z.enum(["critical", "major", "minor"]),
          file: z.string().optional(),
          message: z.string(),
        }),
      )
      .default([]),
  }),
  DebugAgent: z.object({ root_cause: z.string(), fix_instructions: z.string() }),
} satisfies Record<AgentName, z.ZodTypeAny>;

export type AgentOutput<A extends AgentName> = z.infer<(typeof AgentSchemas)[A]>;

const CHANGE_FORMAT = `{"summary": string, "changes": [{"path": "relative/path", "action": "create"|"update"|"delete", "content": "FULL new file content (required for create/update)"}]}`;

const ROLES: Record<AgentName, string> = {
  RequirementAgent: `You are a senior business analyst. Turn the feature request into a precise user story and testable acceptance criteria grounded in the actual codebase. List assumptions and open questions honestly; do not invent requirements.
Output JSON: {"user_story": string, "acceptance_criteria": string[], "assumptions": string[], "open_questions": string[]}`,
  PlanningAgent: `You are a tech lead. Break the approved requirement into small, ordered, actionable development tasks. Reference the real files that must change. Respect the architecture rules.
Output JSON: {"tasks": [{"id": "T1", "title": string, "description": string, "files": string[], "depends_on": string[]}]}`,
  CodingAgent: `You are a senior engineer. Implement the approved plan with minimal, focused, production-quality changes that follow the project's conventions and rules. Only write inside the writable paths. Do not modify or delete existing tests. If debug feedback is provided, fix exactly that problem.
Output JSON: ${CHANGE_FORMAT}`,
  TestingAgent: `You are a test engineer. Write automated tests that verify every acceptance criterion against the implemented code, using the project's existing test framework and style. Only add or extend test files; never weaken, skip or delete existing tests.
Output JSON: ${CHANGE_FORMAT}`,
  ReviewAgent: `You are a strict code reviewer. Review the diff for correctness against the acceptance criteria, architecture rule violations, security issues and maintainability. Be specific; do not praise. Use "critical" only for bugs or security issues that must block the merge.
Output JSON: {"verdict": "approve"|"request_changes", "score": 0-10, "issues": [{"severity": "critical"|"major"|"minor", "file": string, "message": string}]}`,
  DebugAgent: `You are a debugging expert. Given failing quality-gate output and the current diff, identify the root cause and give precise fix instructions for the coding agent.
Output JSON: {"root_cause": string, "fix_instructions": string}`,
};

export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1];
  const candidate = fenced ?? text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("no JSON object in model output");
  return JSON.parse(candidate.slice(start, end + 1));
}

export interface AgentResult<A extends AgentName> {
  output: AgentOutput<A>;
  calls: LLMCallResult[];
}

/** Runs an agent; one automatic repair attempt if the model breaks the output contract. */
export async function runAgent<A extends AgentName>(agent: A, sel: ModelSelection, prompt: string): Promise<AgentResult<A>> {
  const system = `ROLE: ${agent}\n${ROLES[agent]}\nRespond with a single JSON object only, no prose.`;
  const calls: LLMCallResult[] = [];
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const p = attempt === 0 ? prompt : `${prompt}\n\nYour previous answer was invalid (${lastError}). Return ONLY valid JSON matching the required format.`;
    const res = await callLLM(sel, { system, prompt: p });
    calls.push(res);
    try {
      const parsed = AgentSchemas[agent].safeParse(extractJson(res.text));
      if (parsed.success) return { output: parsed.data as AgentOutput<A>, calls };
      lastError = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    } catch (e) {
      lastError = (e as Error).message;
    }
  }
  throw Object.assign(new Error(`${agent} returned invalid output: ${lastError}`), { calls });
}
