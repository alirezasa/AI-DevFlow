// End-to-end: full workflow against the sample project, driven by a scripted OpenAI-compatible server.
// Exercises the real OpenAI adapter, guardrails, sandboxed tests, quality gate, debug retry, approvals and git delivery.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DATA = mkdtempSync(join(tmpdir(), "devflow-e2e-"));
process.env.DEVFLOW_DATA_DIR = DATA;
const { registerProject } = await import("../src/projects.ts");
const { upsertProvider } = await import("../src/providers/registry.ts");
const { startRun, decide, runs, advance } = await import("../src/workflow.ts");

const BUGGY = `import { CartError, subtotalCents, type Cart } from "./cart.ts";
const CODES: Record<string, (s: number) => number> = { SAVE10: (s) => s * 0.9, FLAT500: (s) => s - 500 };
export function applyDiscount(cart: Cart, code: string): number {
  const fn = CODES[code];
  if (!fn) throw new CartError("unknown code");
  return fn(subtotalCents(cart));
}
`;
const FIXED = `import { CartError, subtotalCents, type Cart } from "./cart.ts";
const CODES: Record<string, (s: number) => number> = { SAVE10: (s) => Math.round(s * 0.9), FLAT500: (s) => s - 500 };
/** Returns the discounted total in integer cents, never below zero. */
export function applyDiscount(cart: Cart, code: string): number {
  const fn = CODES[code];
  if (!fn) throw new CartError(\`unknown discount code: \${code}\`);
  return Math.max(0, fn(subtotalCents(cart)));
}
`;
const TESTS = `import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { addItem, emptyCart, CartError } from "../src/cart.ts";
import { applyDiscount } from "../src/discount.ts";
const cart = (c: number) => addItem(emptyCart(), { sku: "A", unitPriceCents: c, quantity: 1 });
describe("applyDiscount", () => {
  it("SAVE10 gives 10% off in integer cents", () => assert.equal(applyDiscount(cart(1005), "SAVE10"), 905));
  it("FLAT500 never goes below zero", () => assert.equal(applyDiscount(cart(300), "FLAT500"), 0));
  it("rejects unknown codes", () => assert.throws(() => applyDiscount(cart(100), "NOPE"), CartError));
});
`;

let codingCalls = 0;
function script(role: string): unknown {
  switch (role) {
    case "RequirementAgent":
      return { user_story: "As a shopper I can apply a discount code", acceptance_criteria: ["SAVE10 = 10% off", "FLAT500 = 500 cents off", "Total never below zero", "Unknown code throws CartError"], assumptions: [], open_questions: [] };
    case "PlanningAgent":
      return { tasks: [{ id: "T1", title: "Add applyDiscount", description: "New module", files: ["src/discount.ts"], depends_on: [] }, { id: "T2", title: "Tests", description: "Cover criteria", files: ["test/discount.test.ts"], depends_on: ["T1"] }] };
    case "CodingAgent":
      codingCalls++;
      return codingCalls === 1
        ? { summary: "first attempt", changes: [{ path: "src/discount.ts", action: "create", content: BUGGY }, { path: ".env", action: "create", content: "X=1" }] }
        : { summary: "fixed rounding and clamping", changes: [{ path: "src/discount.ts", action: "update", content: FIXED }] };
    case "TestingAgent":
      return { summary: "tests for all criteria", changes: [{ path: "test/discount.test.ts", action: "create", content: TESTS }] };
    case "ReviewAgent":
      return codingCalls === 1 ? { verdict: "request_changes", score: 4, issues: [{ severity: "critical", file: "src/discount.ts", message: "floating point cents" }] } : { verdict: "approve", score: 9, issues: [] };
    case "DebugAgent":
      return { root_cause: "Discount math uses floats and can go negative", fix_instructions: "Round to integer cents and clamp at zero" };
  }
}

let server: Server;
let sourceRepo: string;
const waitFor = async (id: string, statuses: string[]) => {
  for (let i = 0; i < 200; i++) {
    await advance(id);
    const r = runs.get(id)!;
    if (statuses.includes(r.status)) return r;
    await new Promise((res) => setTimeout(res, 50));
  }
  throw new Error(`timeout; status ${runs.get(id)?.status}`);
};

before(async () => {
  server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    const role = /ROLE:\s*(\w+)/.exec(body.messages[0].content)![1];
    const content = "```json\n" + JSON.stringify(script(role)) + "\n```";
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ id: "x", object: "chat.completion", created: 0, model: body.model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }], usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 } }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  upsertProvider({ name: "scripted", type: "openai-compatible", baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "test-key", models: [{ id: "scripted-1", inputPrice: 1, outputPrice: 5 }] });
  sourceRepo = join(DATA, "sample");
  execFileSync("sh", ["scripts/demo-setup.sh", sourceRepo]);
});

after(() => server.close());

describe("full workflow", () => {
  it("goes from feature request to a delivered branch, with guardrails and a debug retry", async () => {
    const project = registerProject(sourceRepo);
    const run = startRun(project, "Add discount codes SAVE10 and FLAT500", { default: { provider: "scripted", model: "scripted-1", fallback: [] } });

    let r = await waitFor(run.id, ["waiting_approval"]);
    assert.equal(r.stage, "AwaitingPlanApproval");
    assert.equal(r.plan!.tasks.length, 2);

    decide(run.id, "approve");
    r = await waitFor(run.id, ["waiting_approval", "failed", "needs_human"]);
    assert.equal(r.status, "waiting_approval", r.error);
    assert.equal(r.stage, "AwaitingMergeApproval");

    // First attempt: .env write blocked, tests failed, review critical -> debug -> fixed.
    assert.ok(r.violations.some((v) => v.includes(".env")), "guardrail should block .env");
    assert.equal(r.retries, 1);
    assert.equal(r.debug.length, 1);
    assert.equal(r.gate!.passed, true);
    assert.deepEqual(r.changedFiles.sort(), ["src/discount.ts", "test/discount.test.ts"]);

    decide(run.id, "approve", "LGTM");
    r = await waitFor(run.id, ["completed", "failed"]);
    assert.equal(r.status, "completed", r.error);

    // Branch was delivered to the project repository; main is untouched.
    const branches = execFileSync("git", ["branch", "--list", "devflow/*"], { cwd: sourceRepo, encoding: "utf8" });
    assert.ok(branches.includes(r.branch));
    const files = execFileSync("git", ["ls-tree", "-r", "--name-only", r.branch], { cwd: sourceRepo, encoding: "utf8" });
    assert.ok(files.includes("src/discount.ts") && !files.includes(".env"));

    const m = r.metrics!;
    assert.equal(m.test_pass_rate, 1);
    assert.equal(m.agent_retry_count, 1);
    assert.equal(m.planning_quality, 1);
    assert.ok(m.security_violations >= 1);
    assert.ok(m.total_cost_usd > 0);
  });

  it("rejects decisions when the run is not waiting", () => {
    const [r] = runs.all();
    assert.throws(() => decide(r.id, "approve"), /not waiting/);
  });
});
