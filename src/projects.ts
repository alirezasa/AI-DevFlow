// Project registry: each project = its own repository + its own ai-devflow.yaml.
import { existsSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve, basename } from "node:path";
import { Collection, newId, DATA_DIR } from "./store.ts";
import { loadProjectConfig, type ProjectConfig } from "./config.ts";

export interface Project {
  id: string;
  name: string;
  repoPath: string; // local git repo the platform works against
  source: string; // what the user registered (path or git URL)
  config: ProjectConfig;
  createdAt: string;
  updatedAt: string;
}

export const projects = new Collection<Project>("projects");

const isGitUrl = (s: string) => /^(https?:\/\/|git@|ssh:\/\/)/.test(s);

export function registerProject(source: string): Project {
  if (!source?.trim()) throw new Error("repository path or URL is required");
  let repoPath: string;
  if (isGitUrl(source)) {
    const dir = join(DATA_DIR, "repos", basename(source).replace(/\.git$/, "") + "-" + Date.now().toString(36));
    mkdirSync(join(DATA_DIR, "repos"), { recursive: true });
    execFileSync("git", ["clone", "--quiet", source, dir], { stdio: "pipe" });
    repoPath = dir;
  } else {
    repoPath = resolve(source);
    if (!existsSync(join(repoPath, ".git"))) throw new Error(`${repoPath} is not a git repository`);
  }
  const config = loadProjectConfig(repoPath);
  if (projects.all().some((p) => p.name === config.project_name)) throw new Error(`project "${config.project_name}" is already registered`);
  const now = new Date().toISOString();
  return projects.put({ id: newId("proj"), name: config.project_name, repoPath, source, config, createdAt: now, updatedAt: now });
}

/** Re-reads ai-devflow.yaml (after the team edits it). */
export function reloadProject(id: string): Project {
  const p = projects.get(id);
  if (!p) throw new Error("project not found");
  if (isGitUrl(p.source)) execFileSync("git", ["pull", "--quiet", "--ff-only"], { cwd: p.repoPath, stdio: "pipe" });
  p.config = loadProjectConfig(p.repoPath);
  p.updatedAt = new Date().toISOString();
  return projects.put(p);
}
