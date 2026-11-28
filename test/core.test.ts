import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DEVFLOW_DATA_DIR = mkdtempSync(join(tmpdir(), "devflow-core-"));
const { parseProjectConfig } = await import("../src/config.ts");
const { extractJson } = await import("../src/agents.ts");
const { parseTestCounts } = await import("../src/workflow.ts");
const { encrypt, decrypt } = await import("../src/crypto.ts");
const { resolveModel, upsertProvider, publicProvider } = await import("../src/providers/registry.ts");

const YAML = `project_name: x\nlanguage: typescript\ntest_command: npm test\nllm:\n  default: { provider: a, model: m1 }\n  agents:\n    CodingAgent: { provider: b, model: m2 }\n`;

describe("project config", () => {
  it("parses with defaults", () => {
    const c = parseProjectConfig(YAML);
    assert.equal(c.workflow_settings.max_retries, 2);
    assert.equal(c.workflow_settings.require_merge_approval, true);
  });
  it("rejects disabling merge approval", () => assert.throws(() => parseProjectConfig(YAML + "workflow_settings:\n  require_merge_approval: false\n")));
  it("reports missing fields", () => assert.throws(() => parseProjectConfig("project_name: x"), /test_command/));
});

describe("model resolution", () => {
  const cfg = parseProjectConfig(YAML);
  it("uses project agent setting", () => assert.equal(resolveModel("CodingAgent", cfg).model, "m2"));
  it("falls back to project default", () => assert.equal(resolveModel("ReviewAgent", cfg).model, "m1"));
  it("run default overrides project", () => assert.equal(resolveModel("CodingAgent", cfg, { default: { provider: "c", model: "m3", fallback: [] } }).model, "m3"));
  it("run agent override wins", () =>
    assert.equal(resolveModel("CodingAgent", cfg, { default: { provider: "c", model: "m3", fallback: [] }, agents: { CodingAgent: { provider: "d", model: "m4", fallback: [] } } }).model, "m4"));
});

describe("provider secrets", () => {
  it("round-trips encryption", () => assert.equal(decrypt(encrypt("secret-value")), "secret-value"));
  it("never exposes the key", () => {
    const p = upsertProvider({ name: "p1", type: "openai", apiKey: "sk-test", models: [{ id: "m" }] });
    const pub = publicProvider(p) as Record<string, unknown>;
    assert.equal(pub.hasApiKey, true);
    assert.ok(!JSON.stringify(pub).includes("sk-test"));
  });
  it("rejects duplicate names", () => assert.throws(() => upsertProvider({ name: "p1", type: "openai", models: [{ id: "m" }] })));
});

describe("parsing helpers", () => {
  it("extracts fenced JSON", () => assert.deepEqual(extractJson('Sure:\n```json\n{"a":1}\n```'), { a: 1 }));
  it("extracts bare JSON", () => assert.deepEqual(extractJson('{"a":{"b":2}}'), { a: { b: 2 } }));
  it("parses node:test counts", () => assert.deepEqual(parseTestCounts("# pass 5\n# fail 1"), { passed: 5, failed: 1 }));
  it("parses jest counts", () => assert.deepEqual(parseTestCounts("Tests:       2 failed, 8 passed, 10 total"), { passed: 8, failed: 2 }));
});
