// Isolated execution: each run gets its own git clone; only project-declared commands may run.
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { DATA_DIR } from "./store.ts";
import { maskSecrets } from "./guardrails.ts";

export interface CommandResult {
  name: string;
  command: string;
  exitCode: number;
  durationMs: number;
  output: string;
  timedOut: boolean;
}

const MAX_OUTPUT = 20_000;
export const sandboxMode = () => (process.env.DEVFLOW_SANDBOX === "docker" ? "docker" : "process");

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export function createWorkspace(runId: string, repoPath: string, branch: string): string {
  const ws = join(DATA_DIR, "runs", runId, "workspace");
  mkdirSync(dirname(ws), { recursive: true });
  if (existsSync(ws)) rmSync(ws, { recursive: true, force: true });
  execFileSync("git", ["clone", "--quiet", "--no-hardlinks", repoPath, ws]);
  git(ws, "checkout", "-q", "-b", branch);
  git(ws, "config", "user.name", "AI DevFlow");
  git(ws, "config", "user.email", "devflow@localhost");
  return ws;
}

/**
 * Runs a command declared in ai-devflow.yaml. Agents can never supply commands.
 * process mode: scrubbed env (no host secrets), cwd locked, timeout.
 * docker mode: no network, CPU/memory limits, workspace bind mount only.
 */
export function runCommand(name: string, command: string, cwd: string, timeoutSec: number): Promise<CommandResult> {
  const started = Date.now();
  const image = process.env.DEVFLOW_SANDBOX_IMAGE ?? "node:22-alpine";
  const [bin, args] =
    sandboxMode() === "docker"
      ? ["docker", ["run", "--rm", "--network", "none", "--memory", "1g", "--cpus", "1", "--pids-limit", "256",
          "-v", `${cwd}:/workspace`, "-w", "/workspace", image, "sh", "-c", command]]
      : ["sh", ["-c", command]];
  return new Promise((resolve) => {
    const child = spawn(bin, args as string[], {
      cwd,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd, CI: "1", NODE_ENV: "test" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const onData = (d: Buffer) => {
      if (output.length < MAX_OUTPUT) output += d.toString();
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutSec * 1000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ name, command, exitCode: timedOut ? 124 : code ?? 1, durationMs: Date.now() - started, output: maskSecrets(output.slice(0, MAX_OUTPUT)), timedOut });
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ name, command, exitCode: 127, durationMs: Date.now() - started, output: e.message, timedOut });
    });
  });
}

export const readWs = (ws: string, p: string) => (existsSync(join(ws, p)) ? readFileSync(join(ws, p), "utf8") : undefined);
export function writeWs(ws: string, p: string, content: string) {
  mkdirSync(dirname(join(ws, p)), { recursive: true });
  writeFileSync(join(ws, p), content);
}
export const deleteWs = (ws: string, p: string) => rmSync(join(ws, p), { force: true });
