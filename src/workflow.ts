// Workflow engine: a persisted state machine driving agents from feature request to pull request.
import { Collection, newId } from "./store.ts";
import { AGENT_NAMES, type AgentName, type ProjectConfig } from "./config.ts";
import { runAgent, type AgentOutput, type FileChange } from "./agents.ts";
import { resolveModel, type LLMCallResult, type RunLLMOverrides } from "./providers/registry.ts";
import { buildContext } from "./context.ts";
import { checkPath, detectTestTampering, isTestFile, scanSecrets, maskSecrets } from "./guardrails.ts";
import { createWorkspace, git, runCommand, readWs, writeWs, deleteWs, type CommandResult } from "./sandbox.ts";
import { createPullRequest } from "./git-provider.ts";
import { projects, type Project } from "./projects.ts";

export const STAGES = [
  "FeatureRequest",
  "RequirementAnalysis",
  "TaskPlanning",
  "AwaitingPlanApproval",
  "CodeGeneration",
  "AutomatedTesting",
  "CodeReview",
  "QualityGate",
  "Debugging",
  "AwaitingMergeApproval",
  "PullRequest",
  "Deployment",
] as const;
export type Stage = (typeof STAGES)[number];
export type RunStatus = "running" | "waiting_approval" | "completed" | "failed" | "rejected" | "needs_human" | "cancelled";

export interface AgentRunRecord {
  agent: AgentName;
  stage: Stage;
  iteration: number;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
  ok: boolean;
  error?: string;
  fallbackUsed: boolean;
}

export interface GateCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface Run {
  id: string;
  projectId: string;
  projectName: string;
  featureRequest: string;
  status: RunStatus;
  stage: Stage;
  branch: string;
  workspace?: string;
  llm: RunLLMOverrides;
  retries: number;
  planRevisions: number;
  humanFeedback?: string;
  requirement?: AgentOutput<"RequirementAgent">;
  plan?: AgentOutput<"PlanningAgent">;
  codingSummary?: string;
  testingSummary?: string;
  changedFiles: string[];
  diff?: string;
  testResult?: CommandResult;
  review?: AgentOutput<"ReviewAgent">;
  gate?: { passed: boolean; checks: GateCheck[]; commands: CommandResult[] };
  debug: AgentOutput<"DebugAgent">[];
  violations: string[];
  approvals: { gate: "plan" | "merge"; decision: string; comment?: string; at: string }[];
  agentRuns: AgentRunRecord[];
  logs: { ts: string; level: "info" | "warn" | "error"; stage: Stage; message: string }[];
  pr?: { url?: string; branch: string; commit: string; note: string };
  metrics?: RunMetrics;
  error?: string;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
}

export interface RunMetrics {
  requirement_accuracy: number;
  planning_quality: number | null;
  test_pass_rate: number | null;
  code_quality: number | null;
  security_violations: number;
  workflow_duration_sec: number;
  agent_time_sec: number;
  agent_retry_count: number;
  total_tokens: number;
  total_cost_usd: number;
}

export const runs = new Collection<Run>("runs");

// ---------- helpers ----------

function log(run: Run, message: string, level: "info" | "warn" | "error" = "info") {
  run.logs.push({ ts: new Date().toISOString(), level, stage: run.stage, message: maskSecrets(message) });
}

function save(run: Run) {
  run.updatedAt = new Date().toISOString();
  runs.put(run);
}

function moveTo(run: Run, stage: Stage) {
  run.stage = stage;
  log(run, `→ ${stage}`);
  save(run);
}

async function agentStep<A extends AgentName>(run: Run, cfg: ProjectConfig, agent: A, prompt: string): Promise<AgentOutput<A>> {
  const sel = resolveModel(agent, cfg, run.llm);
  const started = Date.now();
  log(run, `${agent} using ${sel.provider}/${sel.model}`);
  const record = (calls: LLMCallResult[], ok: boolean, error?: string) => {
    const last = calls.at(-1);
    run.agentRuns.push({
      agent,
      stage: run.stage,
      iteration: run.retries,
      provider: last?.provider ?? sel.provider,
      model: last?.model ?? sel.model,
      inputTokens: calls.reduce((s, c) => s + c.inputTokens, 0),
      outputTokens: calls.reduce((s, c) => s + c.outputTokens, 0),
      costUsd: calls.reduce((s, c) => s + c.costUsd, 0),
      durationMs: Date.now() - started,
      ok,
      error,
      fallbackUsed: calls.some((c) => c.attempts.length > 1),
    });
  };
  try {
    const res = await runAgent(agent, sel, prompt);
    record(res.calls, true);
    if (res.calls.length > 1) log(run, `${agent} needed an output-repair attempt`, "warn");
    return res.output;
  } catch (e) {
    record((e as { calls?: LLMCallResult[] }).calls ?? [], false, (e as Error).message);
    throw e;
  }
}

/** Applies agent file changes through the guardrails. Returns violations (blocked changes). */
function applyChanges(run: Run, cfg: ProjectConfig, ws: string, changes: FileChange[], agent: "CodingAgent" | "TestingAgent"): string[] {
  const violations: string[] = [];
  for (const change of changes) {
    const check = checkPath(change.path, cfg.workflow_settings);
    if (!check.ok) {
      violations.push(`${agent}: ${change.path}: ${check.reason}`);
      continue;
    }
    const path = check.path;
    const previous = readWs(ws, path);
    if (agent === "TestingAgent" && !isTestFile(path)) {
      violations.push(`TestingAgent: ${path}: may only write test files`);
      continue;
    }
    if (agent === "CodingAgent" && isTestFile(path) && previous !== undefined) {
      violations.push(`CodingAgent: ${path}: may not modify existing tests`);
      continue;
    }
    const tamper = detectTestTampering(change, previous);
    if (tamper) {
      violations.push(`${agent}: ${tamper}`);
      continue;
    }
    if (change.action === "delete") {
      deleteWs(ws, path);
    } else {
      if (change.content === undefined) {
        violations.push(`${agent}: ${path}: missing content`);
        continue;
      }
      const secrets = scanSecrets(change.content);
      if (secrets.length) {
        violations.push(`${agent}: ${path}: contains secrets (${secrets.map((s) => s.name).join(", ")})`);
        continue;
      }
      writeWs(ws, path, change.content);
    }
    log(run, `${agent} ${change.action} ${path}`);
  }
  for (const v of violations) log(run, `GUARDRAIL BLOCKED ${v}`, "warn");
  run.violations.push(...violations);
  return violations;
}

function refreshDiff(run: Run, ws: string) {
  git(ws, "add", "-A");
  run.diff = git(ws, "diff", "--cached").slice(0, 150_000);
  run.changedFiles = git(ws, "diff", "--cached", "--name-only").split("\n").filter(Boolean);
}

export function parseTestCounts(output: string): { passed: number; failed: number } | undefined {
  const node = /# pass (\d+)[\s\S]*?# fail (\d+)/.exec(output);
  if (node) return { passed: +node[1], failed: +node[2] };
  const jest = /Tests:\s+(?:(\d+) failed, )?(?:\d+ skipped, )?(\d+) passed/.exec(output);
  if (jest) return { passed: +jest[2], failed: +(jest[1] ?? 0) };
  const vitest = /Tests\s+(?:(\d+) failed \| )?(\d+) passed/.exec(output);
  if (vitest) return { passed: +vitest[2], failed: +(vitest[1] ?? 0) };
  const pytest = /(\d+) passed(?:, (\d+) failed)?/.exec(output);
  if (pytest) return { passed: +pytest[1], failed: +(pytest[2] ?? 0) };
  const dotnet = /Passed:\s*(\d+).*?Failed:\s*(\d+)|Failed:\s*(\d+),\s*Passed:\s*(\d+)/.exec(output);
  if (dotnet) return dotnet[1] ? { passed: +dotnet[1], failed: +dotnet[2] } : { passed: +dotnet[4], failed: +dotnet[3] };
}

function computeMetrics(run: Run): RunMetrics {
  const planned = new Set(run.plan?.tasks.flatMap((t) => t.files) ?? []);
  const changed = new Set(run.changedFiles);
  const union = new Set([...planned, ...changed]);
  const inter = [...planned].filter((f) => changed.has(f)).length;
  const counts = run.testResult ? parseTestCounts(run.testResult.output) : undefined;
  const testRate = counts
    ? counts.passed + counts.failed === 0
      ? null
      : counts.passed / (counts.passed + counts.failed)
    : run.testResult
      ? run.testResult.exitCode === 0
        ? 1
        : 0
      : null;
  const end = run.finishedAt ? Date.parse(run.finishedAt) : Date.now();
  return {
    requirement_accuracy: 1 / (1 + run.planRevisions),
    planning_quality: union.size ? inter / union.size : null,
    test_pass_rate: testRate,
    code_quality: run.review ? run.review.score / 10 : null,
    security_violations: run.violations.length,
    workflow_duration_sec: Math.round((end - Date.parse(run.createdAt)) / 1000),
    agent_time_sec: Math.round(run.agentRuns.reduce((s, a) => s + a.durationMs, 0) / 1000),
    agent_retry_count: run.retries,
    total_tokens: run.agentRuns.reduce((s, a) => s + a.inputTokens + a.outputTokens, 0),
    total_cost_usd: +run.agentRuns.reduce((s, a) => s + a.costUsd, 0).toFixed(6),
  };
}

function finish(run: Run, status: RunStatus, error?: string) {
  run.status = status;
  run.error = error;
  run.finishedAt = new Date().toISOString();
  run.metrics = computeMetrics(run);
  log(run, `Run ${status}${error ? `: ${error}` : ""}`, status === "completed" ? "info" : "warn");
  save(run);
}

// ---------- stage handlers ----------

const fmtReq = (r: Run) =>
  r.requirement
    ? `User story: ${r.requirement.user_story}\nAcceptance criteria:\n${r.requirement.acceptance_criteria.map((c, i) => `${i + 1}. ${c}`).join("\n")}`
    : "";
const fmtPlan = (r: Run) =>
  r.plan ? r.plan.tasks.map((t) => `${t.id}. ${t.title} [${t.files.join(", ")}] — ${t.description}`).join("\n") : "";

type Handler = (run: Run, cfg: ProjectConfig, ws: string) => Promise<Stage | "wait" | "done">;

const handlers: Partial<Record<Stage, Handler>> = {
  async FeatureRequest() {
    return "RequirementAnalysis";
  },

  async RequirementAnalysis(run, cfg, ws) {
    const feedback = run.humanFeedback ? `\n\nHUMAN FEEDBACK ON PREVIOUS VERSION:\n${run.humanFeedback}` : "";
    run.requirement = await agentStep(run, cfg, "RequirementAgent", `FEATURE REQUEST: ${run.featureRequest}${feedback}\n\n${buildContext(ws, cfg)}`);
    log(run, `Requirement: ${run.requirement.acceptance_criteria.length} acceptance criteria`);
    return "TaskPlanning";
  },

  async TaskPlanning(run, cfg, ws) {
    const feedback = run.humanFeedback ? `\n\nHUMAN FEEDBACK:\n${run.humanFeedback}` : "";
    run.plan = await agentStep(run, cfg, "PlanningAgent", `FEATURE REQUEST: ${run.featureRequest}\n\n${fmtReq(run)}${feedback}\n\n${buildContext(ws, cfg)}`);
    log(run, `Plan: ${run.plan.tasks.length} tasks`);
    return cfg.workflow_settings.require_plan_approval ? "AwaitingPlanApproval" : "CodeGeneration";
  },

  async AwaitingPlanApproval() {
    return "wait";
  },

  async CodeGeneration(run, cfg, ws) {
    const lastDebug = run.debug.at(-1);
    const fix = lastDebug && run.retries > 0 ? `\n\nPREVIOUS ATTEMPT FAILED THE QUALITY GATE.\nRoot cause: ${lastDebug.root_cause}\nFix instructions: ${lastDebug.fix_instructions}` : "";
    const human = run.humanFeedback ? `\n\nHUMAN REVIEWER FEEDBACK:\n${run.humanFeedback}` : "";
    const focus = run.plan?.tasks.flatMap((t) => t.files) ?? [];
    const out = await agentStep(run, cfg, "CodingAgent", `FEATURE REQUEST: ${run.featureRequest}\n\n${fmtReq(run)}\n\nPLAN:\n${fmtPlan(run)}${fix}${human}\n\n${buildContext(ws, cfg, focus)}`);
    run.codingSummary = out.summary;
    applyChanges(run, cfg, ws, out.changes, "CodingAgent");
    refreshDiff(run, ws);
    return "AutomatedTesting";
  },

  async AutomatedTesting(run, cfg, ws) {
    const out = await agentStep(run, cfg, "TestingAgent", `FEATURE REQUEST: ${run.featureRequest}\n\n${fmtReq(run)}\n\nCURRENT DIFF:\n${run.diff || "(no changes)"}\n\n${buildContext(ws, cfg, run.changedFiles)}`);
    run.testingSummary = out.summary;
    applyChanges(run, cfg, ws, out.changes, "TestingAgent");
    refreshDiff(run, ws);
    log(run, `Running tests: ${cfg.test_command}`);
    run.testResult = await runCommand("test", cfg.test_command, ws, cfg.workflow_settings.command_timeout_sec);
    log(run, `Tests exit code ${run.testResult.exitCode} (${run.testResult.durationMs} ms)`, run.testResult.exitCode ? "warn" : "info");
    return "CodeReview";
  },

  async CodeReview(run, cfg, ws) {
    run.review = await agentStep(run, cfg, "ReviewAgent", `${fmtReq(run)}\n\nARCHITECTURE RULES:\n${cfg.architecture_rules.join("\n")}\nSECURITY RULES:\n${cfg.security_rules.join("\n")}\n\nDIFF:\n${run.diff || "(no changes)"}\n\nTEST OUTPUT (exit ${run.testResult?.exitCode}):\n${run.testResult?.output.slice(-4000) ?? ""}\n\n${buildContext(ws, cfg, run.changedFiles)}`);
    log(run, `Review: ${run.review.verdict}, score ${run.review.score}/10, ${run.review.issues.length} issues`);
    return "QualityGate";
  },

  async QualityGate(run, cfg, ws) {
    const commands: CommandResult[] = [];
    const checks: GateCheck[] = [];
    for (const [name, cmd] of [
      ["build", cfg.build_command],
      ["typecheck", cfg.typecheck_command],
      ["lint", cfg.lint_command],
    ] as const) {
      if (!cmd) continue;
      const res = await runCommand(name, cmd, ws, cfg.workflow_settings.command_timeout_sec);
      commands.push(res);
      checks.push({ name, passed: res.exitCode === 0, detail: `exit ${res.exitCode}` });
    }
    const t = run.testResult;
    checks.push({ name: "tests", passed: t?.exitCode === 0, detail: t ? `exit ${t.exitCode}` : "not run" });
    if (t) commands.push(t);
    const critical = run.review?.issues.filter((i) => i.severity === "critical") ?? [];
    checks.push({ name: "review", passed: critical.length === 0, detail: `${critical.length} critical issue(s), verdict ${run.review?.verdict}` });
    const secrets = scanSecrets(run.diff ?? "");
    checks.push({ name: "secrets", passed: secrets.length === 0, detail: secrets.length ? secrets.map((s) => s.name).join(", ") : "clean" });
    const iterViolations = run.violations.filter((v) => !v.startsWith("[resolved]"));
    checks.push({ name: "guardrails", passed: iterViolations.length === 0, detail: `${iterViolations.length} blocked change(s)` });
    checks.push({ name: "has_changes", passed: run.changedFiles.length > 0, detail: `${run.changedFiles.length} file(s) changed` });
    const passed = checks.every((c) => c.passed);
    run.gate = { passed, checks, commands };
    log(run, `Quality gate ${passed ? "PASSED" : "FAILED"}: ${checks.filter((c) => !c.passed).map((c) => c.name).join(", ") || "all checks green"}`, passed ? "info" : "warn");
    if (passed) return "AwaitingMergeApproval";
    if (run.retries >= cfg.workflow_settings.max_retries) {
      finish(run, "needs_human", `Quality gate still failing after ${run.retries} retries`);
      return "done";
    }
    return "Debugging";
  },

  async Debugging(run, cfg, ws) {
    const failures = run.gate!.checks.filter((c) => !c.passed).map((c) => `- ${c.name}: ${c.detail}`).join("\n");
    const outputs = run.gate!.commands.filter((c) => c.exitCode !== 0).map((c) => `$ ${c.command}\n${c.output.slice(-5000)}`).join("\n\n");
    const review = run.review?.issues.map((i) => `- [${i.severity}] ${i.file ?? ""}: ${i.message}`).join("\n") ?? "";
    const violations = run.violations.filter((v) => !v.startsWith("[resolved]")).join("\n");
    const out = await agentStep(run, cfg, "DebugAgent", `FAILED CHECKS:\n${failures}\n\nCOMMAND OUTPUT:\n${outputs}\n\nREVIEW ISSUES:\n${review}\n\nGUARDRAIL VIOLATIONS:\n${violations}\n\nDIFF:\n${run.diff}\n\n${buildContext(ws, cfg, run.changedFiles)}`);
    run.debug.push(out);
    run.violations = run.violations.map((v) => (v.startsWith("[resolved]") ? v : `[resolved] ${v}`));
    run.retries++;
    log(run, `Debug (retry ${run.retries}/${cfg.workflow_settings.max_retries}): ${out.root_cause}`);
    return "CodeGeneration";
  },

  async AwaitingMergeApproval() {
    return "wait";
  },

  async PullRequest(run, cfg, ws) {
    const title = `[AI DevFlow] ${run.featureRequest.slice(0, 70)}`;
    git(ws, "add", "-A");
    git(ws, "commit", "-q", "-m", `${title}\n\nRun: ${run.id}\nReview score: ${run.review?.score}/10`);
    const commit = git(ws, "rev-parse", "HEAD");
    run.pr = await createPullRequest(ws, cfg, run.branch, title, prBody(run));
    run.pr.commit = commit;
    log(run, `Pull request: ${run.pr.url ?? run.pr.note}`);
    return "Deployment";
  },

  async Deployment(run) {
    log(run, "Deployment is disabled in the MVP (automated_deployment: false). Merge the PR to deploy via your CI/CD.");
    finish(run, "completed");
    return "done";
  },
};

function prBody(run: Run): string {
  return [
    `## Feature request\n${run.featureRequest}`,
    `## Acceptance criteria\n${run.requirement?.acceptance_criteria.map((c) => `- [ ] ${c}`).join("\n") ?? ""}`,
    `## Plan\n${fmtPlan(run)}`,
    `## Quality gate\n${run.gate?.checks.map((c) => `- ${c.passed ? "✅" : "❌"} ${c.name}: ${c.detail}`).join("\n") ?? ""}`,
    `## Review\nScore ${run.review?.score}/10 — ${run.review?.issues.length ?? 0} issue(s)`,
    `## Agents\n${run.agentRuns.map((a) => `- ${a.agent}: ${a.provider}/${a.model}`).join("\n")}`,
    `\n_Generated by AI DevFlow run \`${run.id}\`, approved by a human reviewer._`,
  ].join("\n\n");
}

// ---------- engine ----------

const active = new Map<string, Promise<void>>();

/** Drives a run until it needs a human or terminates. Serialized per run. */
export function advance(runId: string): Promise<void> {
  const prev = active.get(runId) ?? Promise.resolve();
  const next = prev.then(() => drive(runId)).finally(() => {
    if (active.get(runId) === next) active.delete(runId);
  });
  active.set(runId, next);
  return next;
}

async function drive(runId: string) {
  const run = runs.get(runId);
  if (!run || run.status !== "running") return;
  const project = projects.get(run.projectId);
  if (!project) return finish(run, "failed", "project no longer exists");
  const cfg = project.config;
  try {
    if (!run.workspace) {
      run.workspace = createWorkspace(run.id, project.repoPath, run.branch);
      log(run, `Workspace ready on branch ${run.branch}`);
      save(run);
    }
    for (;;) {
      const current = runs.get(runId);
      if (!current || current.status !== "running") return; // cancelled meanwhile
      const handler = handlers[run.stage]!;
      const next = await handler(run, cfg, run.workspace);
      if (next === "done") return;
      if (next === "wait") {
        run.status = "waiting_approval";
        log(run, "Waiting for human approval");
        save(run);
        return;
      }
      moveTo(run, next);
    }
  } catch (e) {
    finish(run, "failed", (e as Error).message);
  }
}

export function startRun(project: Project, featureRequest: string, llm: RunLLMOverrides = {}): Run {
  if (!featureRequest.trim()) throw new Error("featureRequest is required");
  for (const k of Object.keys(llm.agents ?? {})) if (!AGENT_NAMES.includes(k as AgentName)) throw new Error(`Unknown agent ${k}`);
  const id = newId("run");
  const now = new Date().toISOString();
  const run: Run = {
    id,
    projectId: project.id,
    projectName: project.name,
    featureRequest: featureRequest.trim(),
    status: "running",
    stage: "FeatureRequest",
    branch: `devflow/${id}`,
    llm,
    retries: 0,
    planRevisions: 0,
    changedFiles: [],
    debug: [],
    violations: [],
    approvals: [],
    agentRuns: [],
    logs: [],
    createdAt: now,
    updatedAt: now,
  };
  log(run, `Run created for "${run.featureRequest}"`);
  save(run);
  void advance(id);
  return run;
}

export type Decision = "approve" | "revise" | "reject";

/** Human-in-the-loop gate. Merge approval can never be skipped. */
export function decide(runId: string, decision: Decision, comment?: string): Run {
  const run = runs.get(runId);
  if (!run) throw new Error("run not found");
  if (run.status !== "waiting_approval") throw new Error(`run is not waiting for approval (status: ${run.status})`);
  const gate = run.stage === "AwaitingPlanApproval" ? "plan" : "merge";
  run.approvals.push({ gate, decision, comment, at: new Date().toISOString() });
  log(run, `Human ${decision} at ${gate} gate${comment ? `: ${comment}` : ""}`);
  if (decision === "reject") {
    finish(run, "rejected", comment);
    return run;
  }
  if (decision === "revise" && !comment?.trim()) throw new Error("feedback is required to request a revision");
  run.humanFeedback = decision === "revise" ? comment : undefined;
  run.status = "running";
  if (gate === "plan") {
    if (decision === "revise") run.planRevisions++;
    moveTo(run, decision === "approve" ? "CodeGeneration" : "RequirementAnalysis");
  } else {
    moveTo(run, decision === "approve" ? "PullRequest" : "CodeGeneration");
  }
  void advance(run.id);
  return run;
}

export function cancelRun(runId: string): Run {
  const run = runs.get(runId);
  if (!run) throw new Error("run not found");
  if (["completed", "failed", "rejected", "cancelled"].includes(run.status)) return run;
  finish(run, "cancelled");
  return run;
}

/** Crash recovery: resume runs that were mid-flight when the server stopped. */
export function resumeInterrupted() {
  for (const r of runs.all()) if (r.status === "running") void advance(r.id);
}
