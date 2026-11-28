// Deterministic offline provider: lets the whole platform (workflow, approvals, gates, metrics)
// run end-to-end with no API key. It never edits code.
import type { ChatRequest } from "./types.ts";

export function mockRespond(req: ChatRequest): string {
  const role = /ROLE:\s*(\w+)/.exec(req.system)?.[1] ?? "";
  const feature = /FEATURE REQUEST:\s*([^\n]+)/.exec(req.prompt)?.[1]?.trim() ?? "the requested feature";
  switch (role) {
    case "RequirementAgent":
      return JSON.stringify({
        user_story: `As a user, I want ${feature}, so that I get the intended value.`,
        acceptance_criteria: [`${feature} works for valid input`, "Invalid input is rejected with a clear error", "Existing tests keep passing"],
        assumptions: ["Mock provider: no real analysis performed"],
        open_questions: [],
      });
    case "PlanningAgent":
      return JSON.stringify({
        tasks: [
          { id: "T1", title: "Implement core logic", description: feature, files: [], depends_on: [] },
          { id: "T2", title: "Add tests", description: "Cover acceptance criteria", files: [], depends_on: ["T1"] },
        ],
      });
    case "CodingAgent":
    case "TestingAgent":
      return JSON.stringify({ summary: "Mock provider makes no code changes.", changes: [] });
    case "ReviewAgent":
      return JSON.stringify({ verdict: "approve", score: 8, issues: [] });
    case "DebugAgent":
      return JSON.stringify({ root_cause: "Unknown (mock)", fix_instructions: "Re-check failing command output." });
    default:
      return "{}";
  }
}
