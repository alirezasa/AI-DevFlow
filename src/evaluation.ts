// Evaluation engine: aggregates run metrics per project and per provider/model.
import { runs, type Run } from "./workflow.ts";

const avg = (xs: (number | null | undefined)[]) => {
  const v = xs.filter((x): x is number => typeof x === "number");
  return v.length ? +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(3) : null;
};

function summarize(rs: Run[]) {
  const done = rs.filter((r) => r.metrics);
  return {
    runs: rs.length,
    completed: rs.filter((r) => r.status === "completed").length,
    needs_human: rs.filter((r) => r.status === "needs_human").length,
    failed: rs.filter((r) => r.status === "failed").length,
    success_rate: done.length ? +(done.filter((r) => r.status === "completed").length / done.length).toFixed(3) : null,
    requirement_accuracy: avg(done.map((r) => r.metrics!.requirement_accuracy)),
    planning_quality: avg(done.map((r) => r.metrics!.planning_quality)),
    test_pass_rate: avg(done.map((r) => r.metrics!.test_pass_rate)),
    code_quality: avg(done.map((r) => r.metrics!.code_quality)),
    security_violations: done.reduce((s, r) => s + r.metrics!.security_violations, 0),
    avg_workflow_duration_sec: avg(done.map((r) => r.metrics!.workflow_duration_sec)),
    avg_retry_count: avg(done.map((r) => r.metrics!.agent_retry_count)),
    total_cost_usd: +done.reduce((s, r) => s + r.metrics!.total_cost_usd, 0).toFixed(4),
  };
}

export function evaluationReport() {
  const all = runs.all();
  const byProject: Record<string, ReturnType<typeof summarize>> = {};
  for (const name of new Set(all.map((r) => r.projectName))) byProject[name] = summarize(all.filter((r) => r.projectName === name));

  // Per agent + model: reliability, latency and cost, to compare providers objectively.
  const byModel: Record<string, { calls: number; failures: number; fallbacks: number; avg_latency_ms: number | null; tokens: number; cost_usd: number }> = {};
  for (const a of all.flatMap((r) => r.agentRuns)) {
    const k = `${a.agent} · ${a.provider}/${a.model}`;
    const e = (byModel[k] ??= { calls: 0, failures: 0, fallbacks: 0, avg_latency_ms: 0, tokens: 0, cost_usd: 0 });
    e.avg_latency_ms = Math.round(((e.avg_latency_ms ?? 0) * e.calls + a.durationMs) / (e.calls + 1));
    e.calls++;
    if (!a.ok) e.failures++;
    if (a.fallbackUsed) e.fallbacks++;
    e.tokens += a.inputTokens + a.outputTokens;
    e.cost_usd = +(e.cost_usd + a.costUsd).toFixed(6);
  }
  return { overall: summarize(all), byProject, byModel };
}
