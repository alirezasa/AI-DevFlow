# Architecture decisions

## ADR-1: Custom state machine instead of LangGraph
The SDLC workflow is a known graph with a few loops (plan revision, debug retry) and long human pauses. A small explicit state machine persisted after every transition gives deterministic, testable control flow and crash recovery (`resumeInterrupted`), and anyone can read it in one file. LangGraph would add a dependency and abstraction without enabling anything we need yet.

## ADR-2: Strict output contracts per agent
Each agent must return JSON validated by a zod schema, with one automatic repair attempt. Free-form text would make the next stage guess. Contracts make failures explicit and measurable (the repair rate shows up in the logs).

## ADR-3: Agents never run commands
Only commands declared in the project's `ai-devflow.yaml` are executed. This removes a whole class of prompt-injection and destructive-command risk. Agents influence execution only through file changes, and those pass the path policy.

## ADR-4: Maximum two retries, then a human
Unbounded self-repair loops burn money and tend to "fix" tests instead of code. Two debug iterations catch most mechanical failures. Beyond that, a human looks at the run (`needs_human`).

## ADR-5: Merge approval cannot be disabled
The schema types `require_merge_approval` as `literal(true)`. Generated code reaches the main branch only through a human. Plan approval stays configurable for low-risk projects.

## ADR-6: Provider-agnostic adapters, selected at runtime
Model quality, price and availability change quickly. Providers are data (stored in the registry, keys encrypted), and the selection cascades from run to project to platform. Each provider uses its official SDK. Recording provider and model on every agent call turns model choice into an evaluated decision instead of a guess.

## ADR-7: Test-tampering detection
A known failure mode of coding agents is to make the build green by weakening tests. The platform blocks test deletion, new skip/only markers and removed assertions, and CodingAgent cannot edit existing tests at all.
