import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkPath, scanSecrets, maskSecrets, detectTestTampering, globToRegExp } from "../src/guardrails.ts";

const policy = { allowed_paths: ["src/**", "test/**"], denied_paths: ["src/legacy/**"] };

describe("checkPath", () => {
  it("allows files inside allowed_paths", () => assert.equal(checkPath("src/a/b.ts", policy).ok, true));
  it("blocks traversal", () => assert.equal(checkPath("src/../../etc/passwd", policy).ok, false));
  it("blocks absolute paths", () => assert.equal(checkPath("/etc/passwd", policy).ok, false));
  it("blocks .env even inside allowed paths", () => assert.equal(checkPath("src/.env", policy).ok, false));
  it("blocks the platform config file", () => assert.equal(checkPath("ai-devflow.yaml", { ...policy, allowed_paths: ["**"] }).ok, false));
  it("blocks CI workflows", () => assert.equal(checkPath(".github/workflows/ci.yml", { ...policy, allowed_paths: ["**"] }).ok, false));
  it("honours project denied_paths", () => assert.equal(checkPath("src/legacy/x.ts", policy).ok, false));
  it("blocks paths outside allowed_paths", () => assert.equal(checkPath("package.json", policy).ok, false));
});

describe("globToRegExp", () => {
  it("** matches nested dirs and root", () => {
    assert.ok(globToRegExp("**/*.pem").test("a/b/c.pem"));
    assert.ok(globToRegExp("**/*.pem").test("c.pem"));
    assert.ok(!globToRegExp("src/*.ts").test("src/a/b.ts"));
  });
});

describe("secrets", () => {
  const key = "sk-ant-api03-" + "x".repeat(40);
  it("detects API keys", () => assert.equal(scanSecrets(`const k = "${key}"`).length > 0, true));
  it("masks secrets in logs", () => assert.ok(!maskSecrets(`token ${key}`).includes(key)));
  it("ignores normal code", () => assert.deepEqual(scanSecrets("const total = price * qty;"), []));
});

describe("detectTestTampering", () => {
  const before = `it("a", () => { expect(1).toBe(1); expect(2).toBe(2); });`;
  it("flags deleting tests", () => assert.ok(detectTestTampering({ path: "test/a.test.ts", action: "delete" }, before)));
  it("flags added .skip", () => assert.ok(detectTestTampering({ path: "test/a.test.ts", action: "update", content: before.replace("it(", "it.skip(") }, before)));
  it("flags removed assertions", () => assert.ok(detectTestTampering({ path: "test/a.test.ts", action: "update", content: `it("a", () => { expect(1).toBe(1); });` }, before)));
  it("allows adding tests", () => assert.equal(detectTestTampering({ path: "test/a.test.ts", action: "update", content: before + before }, before), undefined));
  it("ignores non-test files", () => assert.equal(detectTestTampering({ path: "src/a.ts", action: "delete" }, "x"), undefined));
});
