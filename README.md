# AI DevFlow

A centralized platform that drives the software development lifecycle with AI agents, from a feature request to a reviewed pull request. It works across multiple projects and adds guardrails, quality gates, human approvals and evaluation.

```
FeatureRequest → RequirementAnalysis → TaskPlanning → 🔒 Plan approval
  → CodeGeneration → AutomatedTesting → CodeReview → QualityGate ──fail──► Debugging ─┐
                                              ▲              (max 2 retries)          │
                                              └───────────────────────────────────────┘
  → 🔒 Merge approval → PullRequest → Deployment (disabled in MVP)
```

## Quick start

Requires Node.js ≥ 22.18 (native TypeScript, no build step) and git.

```bash
npm install
npm run demo:setup            # creates a sample git repo at data/demo/sample-api
npm start                     # http://127.0.0.1:3000
```

1. **AI Providers:** add Claude (`anthropic`), OpenAI (`openai`), or any OpenAI-compatible API (OpenRouter, DeepSeek, Groq, Ollama, vLLM…). A `mock` provider exists so you can try the platform with no key.
2. **Projects:** register `data/demo/sample-api` (any local repo path or git URL that contains `ai-devflow.yaml`).
3. **Workflows:** enter a feature request, pick a model profile or per-agent models, and start. Approve the plan, review the diff/tests/review, and approve the merge.

```bash
npm run check                 # typecheck + unit + end-to-end tests
```

## Choosing models at runtime

Providers are defined in the dashboard (keys are AES-256-GCM encrypted at rest and never returned by the API). The model for each agent is resolved in this order:

1. Run override for that agent (chosen when starting the workflow)
2. Run-wide model profile
3. `llm.agents.<Agent>` in the project's `ai-devflow.yaml`
4. `llm.default` in `ai-devflow.yaml`
5. Platform default (`DEVFLOW_DEFAULT_PROVIDER` / `DEVFLOW_DEFAULT_MODEL`, else `mock`)

Each selection can declare a `fallback` chain (`provider/model`), which is tried when a call fails. The Anthropic adapter also enables server-side refusal fallbacks. Every agent call records its provider, model, tokens, cost, latency and whether a fallback was used, so the **Evaluation** tab can compare models objectively.

## Project configuration: `ai-devflow.yaml`

See [`examples/sample-api/ai-devflow.yaml`](examples/sample-api/ai-devflow.yaml). Fields: `project_name`, `language`, `framework`, `repository`, `build_command`, `test_command`, `lint_command`, `typecheck_command`, `architecture_rules`, `security_rules`, `project_context`, `workflow_settings`, `llm`.

## Guardrails

| Guardrail | Implementation |
|---|---|
| Restricted file access | Writes must match `allowed_paths`. A global deny list (`.env*`, `.git/`, keys, `secrets/`, `node_modules/`, `ai-devflow.yaml`, CI workflows) applies to every project, and path traversal and absolute paths are blocked |
| Limited shell commands | Agents can **never** supply commands. Only the build/test/lint/typecheck commands declared in the project config are run |
| Sandboxed execution | Each run gets its own git clone and branch. Commands run with a scrubbed environment (no host secrets) and a timeout. Set `DEVFLOW_SANDBOX=docker` to run them in a container with no network, plus CPU, memory and PID limits |
| Secrets protection | Agent output and the final diff are scanned for keys and credentials, and secrets are masked in logs |
| Test tampering | CodingAgent cannot edit existing tests. No agent can delete tests, add `.skip`/`.only`, or remove assertions |
| Retry limit | `max_retries` (default 2), then the run stops as `needs_human` |
| Human approval | Plan approval is configurable. Merge approval is **mandatory**: the schema rejects disabling it. Deployment is off in the MVP |

## Quality gate

A run passes only if build, typecheck, lint and tests all exit 0, the review has no critical issues, the diff contains no secrets, no change was blocked by a guardrail, and the diff is non-empty. Failures go to the DebugAgent with the command output, and its diagnosis is fed back to the CodingAgent.

## Evaluation metrics

| Metric | How it is measured |
|---|---|
| requirement_accuracy | 1 / (1 + human plan revisions) |
| planning_quality | Jaccard overlap between the files in the plan and the files actually changed |
| test_pass_rate | Parsed from the test runner (node:test, Jest, Vitest, pytest, dotnet), else the exit code |
| code_quality | ReviewAgent score / 10 |
| security_violations | Changes blocked by guardrails plus secret findings |
| workflow_duration / agent time | Wall clock vs. time spent in model calls |
| agent_retry_count | Debug loop iterations |
| Cost and tokens | Per agent and per provider/model |

## Architecture

```
src/
  server.ts          HTTP API + static dashboard (node:http, no framework)
  workflow.ts        Orchestrator / workflow engine: persisted state machine, approvals, quality gate, metrics
  agents.ts          6 reusable agents: role prompts + zod output contracts + JSON repair retry
  providers/         Provider registry, adapters (anthropic, openai, openai-compatible, mock), fallback chain
  context.ts         Context manager: rules, docs, file tree, source within a token budget
  guardrails.ts      Path policy, secret scanning/masking, test-tampering detection
  sandbox.ts         Isolated workspaces and the command runner (process or docker)
  projects.ts        Project registry (one repo + one ai-devflow.yaml per project)
  git-provider.ts    Branch push and GitHub PR creation (GITHUB_TOKEN)
  evaluation.ts      Aggregated metrics per project and per agent×model
public/              Dashboard (vanilla JS)
examples/sample-api  Sample TypeScript project used by the demo and the e2e test
```

Design decisions are recorded in [`docs/decisions.md`](docs/decisions.md).

## Environment variables

| Variable | Purpose |
|---|---|
| `PORT`, `HOST` | Server bind address (default `127.0.0.1:3000`) |
| `DEVFLOW_DATA_DIR` | Where state, workspaces and the dev master key live (default `./data`) |
| `DEVFLOW_MASTER_KEY` | Master key for API-key encryption (recommended in production) |
| `DEVFLOW_SANDBOX` | `process` (default) or `docker` |
| `DEVFLOW_SANDBOX_IMAGE` | Container image for docker mode (default `node:22-alpine`) |
| `GITHUB_TOKEN`, `DEVFLOW_BASE_BRANCH` | Open real GitHub PRs for projects whose `repository` is a GitHub URL |

## MVP limitations (roadmap)

- No authentication: bind to localhost or put it behind an authenticating proxy.
- State is stored in JSON files behind a small `Collection` interface, which is ready to swap for PostgreSQL/Prisma.
- Agents return whole-file edits rather than running a multi-turn tool-use loop. A tool-use loop (read/search/edit) is the next step for large repositories.
- Process sandbox mode is isolation-lite. Use docker mode for untrusted code.
