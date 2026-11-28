// Delivers the approved branch: pushes to the project's origin and, for GitHub repos with a token, opens a PR.
import { git } from "./sandbox.ts";
import type { ProjectConfig } from "./config.ts";

export async function createPullRequest(ws: string, cfg: ProjectConfig, branch: string, title: string, body: string) {
  const token = process.env.GITHUB_TOKEN;
  const gh = cfg.repository && /github\.com[/:]([^/]+)\/([^/.]+)/.exec(cfg.repository);
  if (gh && token) {
    const [, owner, repo] = gh;
    // Token is passed via an HTTP header for this one command, never written to git config or logs.
    const auth = Buffer.from(`x-access-token:${token}`).toString("base64");
    git(ws, "-c", `http.extraHeader=Authorization: Basic ${auth}`, "push", "-q", `https://github.com/${owner}/${repo}.git`, `HEAD:refs/heads/${branch}`);
    const base = process.env.DEVFLOW_BASE_BRANCH ?? "main";
    const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/pulls`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "ai-devflow" },
      body: JSON.stringify({ title, body, head: branch, base }),
    });
    const data = (await res.json()) as { html_url?: string; message?: string };
    if (!res.ok) throw new Error(`GitHub PR creation failed: ${data.message ?? res.status}`);
    return { url: data.html_url, branch, commit: "", note: "GitHub pull request opened (merge requires human approval on GitHub)" };
  }
  // Local delivery: push the branch back to the project repository for review/merge.
  git(ws, "push", "-q", "origin", `HEAD:refs/heads/${branch}`);
  return { branch, commit: "", note: `Branch ${branch} pushed to project repository (set GITHUB_TOKEN + repository URL to open a GitHub PR)` };
}
