// HTTP API + dashboard. Zero framework: node:http keeps the attack surface and install small.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENT_NAMES, parseProjectConfig } from "./config.ts";
import { projects, registerProject, reloadProject } from "./projects.ts";
import { providers, upsertProvider, publicProvider, testProvider, ensureMockProvider } from "./providers/registry.ts";
import { PROVIDER_TYPES } from "./providers/types.ts";
import { runs, startRun, decide, cancelRun, resumeInterrupted, STAGES, type Run } from "./workflow.ts";
import { evaluationReport } from "./evaluation.ts";
import { sandboxMode } from "./sandbox.ts";

const PUBLIC = join(fileURLToPath(new URL(".", import.meta.url)), "..", "public");
const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function body(req: IncomingMessage): Promise<any> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1_000_000) throw new HttpError(413, "body too large");
  }
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, "invalid JSON body");
  }
}

const json = (res: ServerResponse, status: number, data: unknown) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
};

const runSummary = (r: Run) => ({
  id: r.id, projectName: r.projectName, featureRequest: r.featureRequest, status: r.status, stage: r.stage,
  retries: r.retries, createdAt: r.createdAt, updatedAt: r.updatedAt, metrics: r.metrics,
});

type Route = [method: string, pattern: RegExp, handler: (req: IncomingMessage, m: RegExpMatchArray, url: URL) => Promise<unknown> | unknown];

const routes: Route[] = [
  ["GET", /^\/api\/meta$/, () => ({ agents: AGENT_NAMES, stages: STAGES, providerTypes: PROVIDER_TYPES, sandbox: sandboxMode() })],

  // Providers
  ["GET", /^\/api\/providers$/, () => providers.all().map(publicProvider)],
  ["POST", /^\/api\/providers$/, async (req) => publicProvider(upsertProvider(await body(req)))],
  ["PUT", /^\/api\/providers\/([\w-]+)$/, async (req, m) => publicProvider(upsertProvider(await body(req), m[1]))],
  ["DELETE", /^\/api\/providers\/([\w-]+)$/, (_r, m) => ({ deleted: providers.delete(m[1]) })],
  ["POST", /^\/api\/providers\/([\w-]+)\/test$/, (_r, m) => testProvider(m[1])],

  // Projects
  ["GET", /^\/api\/projects$/, () => projects.all()],
  ["POST", /^\/api\/projects$/, async (req) => registerProject((await body(req)).source)],
  ["POST", /^\/api\/projects\/validate$/, async (req) => {
    try {
      return { valid: true, config: parseProjectConfig((await body(req)).yaml ?? "") };
    } catch (e) {
      return { valid: false, error: (e as Error).message };
    }
  }],
  ["POST", /^\/api\/projects\/([\w-]+)\/reload$/, (_r, m) => reloadProject(m[1])],
  ["DELETE", /^\/api\/projects\/([\w-]+)$/, (_r, m) => ({ deleted: projects.delete(m[1]) })],

  // Runs
  ["GET", /^\/api\/runs$/, (_r, _m, url) => {
    const pid = url.searchParams.get("projectId");
    return runs.all().filter((r) => !pid || r.projectId === pid).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(runSummary);
  }],
  ["POST", /^\/api\/runs$/, async (req) => {
    const b = await body(req);
    const project = projects.get(b.projectId);
    if (!project) throw new HttpError(404, "project not found");
    return startRun(project, b.featureRequest ?? "", b.llm ?? {});
  }],
  ["GET", /^\/api\/runs\/([\w-]+)$/, (_r, m) => runs.get(m[1]) ?? Promise.reject(new HttpError(404, "run not found"))],
  ["POST", /^\/api\/runs\/([\w-]+)\/decision$/, async (req, m) => {
    const b = await body(req);
    if (!["approve", "revise", "reject"].includes(b.decision)) throw new HttpError(400, "decision must be approve|revise|reject");
    return decide(m[1], b.decision, b.comment);
  }],
  ["POST", /^\/api\/runs\/([\w-]+)\/cancel$/, (_r, m) => cancelRun(m[1])],

  // Evaluation
  ["GET", /^\/api\/evaluation$/, () => evaluationReport()],
];

export function createApp() {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (url.pathname.startsWith("/api/")) {
        for (const [method, pattern, handler] of routes) {
          const m = url.pathname.match(pattern);
          if (m && req.method === method) return json(res, 200, await handler(req, m, url));
        }
        throw new HttpError(404, "not found");
      }
      const file = normalize(join(PUBLIC, url.pathname === "/" ? "index.html" : url.pathname));
      if (!file.startsWith(PUBLIC) || !existsSync(file)) throw new HttpError(404, "not found");
      res.writeHead(200, { "Content-Type": MIME[extname(file)] ?? "application/octet-stream" });
      res.end(readFileSync(file));
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 400;
      json(res, status, { error: (e as Error).message });
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  ensureMockProvider();
  resumeInterrupted();
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? "127.0.0.1";
  createApp().listen(port, host, () => console.log(`AI DevFlow running at http://${host}:${port} (sandbox: ${sandboxMode()})`));
}
