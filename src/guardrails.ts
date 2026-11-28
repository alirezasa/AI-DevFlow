// Guardrails: file access policy, secret detection/masking, test-tampering detection.
import { posix } from "node:path";

/** Paths an agent may never touch, regardless of project config. */
export const ALWAYS_DENIED = [
  ".env", ".env.*", "**/.env", "**/.env.*",
  ".git/**", "**/.git/**",
  "**/*.pem", "**/*.key", "**/id_rsa*",
  "secrets/**", "**/secrets/**",
  "node_modules/**", "**/node_modules/**",
  "ai-devflow.yaml", // agents cannot change their own guardrails
  ".github/workflows/**", // nor CI definitions
];

export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        re += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
        i += glob[i + 2] === "/" ? 2 : 1;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

const matchesAny = (p: string, globs: string[]) => globs.some((g) => globToRegExp(g).test(p));

export interface PathPolicy {
  allowed_paths: string[];
  denied_paths: string[];
}

export function checkPath(rawPath: string, policy: PathPolicy): { ok: true; path: string } | { ok: false; reason: string } {
  if (!rawPath || rawPath.includes("\0")) return { ok: false, reason: "empty or invalid path" };
  if (rawPath.startsWith("/") || /^[a-zA-Z]:/.test(rawPath)) return { ok: false, reason: "absolute paths are not allowed" };
  const p = posix.normalize(rawPath.replace(/\\/g, "/"));
  if (p === ".." || p.startsWith("../")) return { ok: false, reason: "path escapes the workspace" };
  if (matchesAny(p, ALWAYS_DENIED)) return { ok: false, reason: "path is on the global deny list" };
  if (matchesAny(p, policy.denied_paths)) return { ok: false, reason: "path is denied by project config" };
  if (!matchesAny(p, policy.allowed_paths)) return { ok: false, reason: "path is outside allowed_paths" };
  return { ok: true, path: p };
}

const SECRET_PATTERNS: { name: string; re: RegExp }[] = [
  { name: "Anthropic API key", re: /sk-ant-[A-Za-z0-9_-]{20,}/g },
  { name: "OpenAI API key", re: /sk-(?:proj-)?[A-Za-z0-9_-]{32,}/g },
  { name: "GitHub token", re: /gh[pousr]_[A-Za-z0-9]{30,}/g },
  { name: "AWS access key", re: /AKIA[0-9A-Z]{16}/g },
  { name: "Private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { name: "Hardcoded credential", re: /(?:password|passwd|secret|api_?key|token)\s*[:=]\s*["'][^"'\s]{8,}["']/gi },
];

export function scanSecrets(text: string): { name: string; match: string }[] {
  const found: { name: string; match: string }[] = [];
  for (const { name, re } of SECRET_PATTERNS) {
    for (const m of text.matchAll(re)) found.push({ name, match: m[0].slice(0, 12) + "…" });
  }
  return found;
}

export function maskSecrets(text: string): string {
  let out = text;
  for (const { re } of SECRET_PATTERNS) out = out.replace(re, "[REDACTED]");
  return out;
}

const TEST_FILE = /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]+\.py$/;
export const isTestFile = (p: string) => TEST_FILE.test(p);

/** Detects agents weakening tests to get a green build (a classic AI failure mode). */
export function detectTestTampering(
  change: { path: string; action: string; content?: string },
  previous: string | undefined,
): string | undefined {
  if (!isTestFile(change.path)) return;
  if (change.action === "delete") return `deleting test file ${change.path} is not allowed`;
  const content = change.content ?? "";
  const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;
  const skipRe = /\b(?:it|test|describe)\.(?:skip|only|todo)\b|\bx(?:it|describe)\(|@pytest\.mark\.skip|\[Fact\(Skip/g;
  if (count(content, skipRe) > count(previous ?? "", skipRe)) return `${change.path} adds skipped/focused tests`;
  if (previous !== undefined) {
    const assertRe = /\b(?:expect|assert\w*)\s*[.(]/g;
    if (count(content, assertRe) < count(previous, assertRe)) return `${change.path} removes assertions`;
  }
}
