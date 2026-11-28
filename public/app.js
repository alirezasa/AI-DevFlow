// AI DevFlow dashboard (vanilla JS, no build step).
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (n, d = 2) => (n === null || n === undefined ? "—" : typeof n === "number" ? +n.toFixed(d) : n);
const pct = (n) => (n === null || n === undefined ? "—" : `${Math.round(n * 100)}%`);

async function api(path, opts = {}) {
  const res = await fetch(`/api${path}`, { headers: { "Content-Type": "application/json" }, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

let META = { agents: [], stages: [], providerTypes: [] };
let timer;
const state = { view: "runs", runId: null };

function go(view, runId = null) {
  state.view = view;
  state.runId = runId;
  clearInterval(timer);
  document.querySelectorAll("#nav button").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  render();
}

async function render() {
  const app = $("#app");
  try {
    if (state.view === "runs") app.innerHTML = state.runId ? await runDetail(state.runId) : await runsView();
    if (state.view === "projects") app.innerHTML = await projectsView();
    if (state.view === "providers") app.innerHTML = await providersView();
    if (state.view === "evaluation") app.innerHTML = await evaluationView();
    bind();
  } catch (e) {
    app.innerHTML = `<div class="card err">${esc(e.message)}</div>`;
  }
}

// ---------------- Runs ----------------
async function runsView() {
  const [projects, providers, list] = await Promise.all([api("/projects"), api("/providers"), api("/runs")]);
  if (list.some((r) => r.status === "running")) timer = setInterval(() => !state.runId && state.view === "runs" && render(), 3000);
  const modelOptions = providers.flatMap((p) => p.models.map((m) => `<option value="${esc(p.name)}|${esc(m.id)}">${esc(p.name)} / ${esc(m.id)}</option>`)).join("");
  return `
  <div class="card">
    <h2>Start a workflow</h2>
    ${projects.length ? "" : `<p class="muted">Register a project first (Projects tab).</p>`}
    <div class="row">
      <div><label>Project</label><select id="nr-project">${projects.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select></div>
      <div><label>Model profile for all agents</label><select id="nr-default"><option value="">Project configuration (ai-devflow.yaml)</option>${modelOptions}</select></div>
    </div>
    <label>Feature request</label>
    <textarea id="nr-feature" placeholder="e.g. Add discount codes: applyDiscount(cart, code) supports SAVE10 (10% off) and FLAT500 (500 cents off); total never below zero; unknown codes throw CartError."></textarea>
    <details><summary class="muted" style="cursor:pointer;margin-top:8px">Per-agent model override</summary>
      <div class="grid" style="margin-top:8px">${META.agents.map((a) => `<div><label>${a}</label><select data-agent="${a}"><option value="">(inherit)</option>${modelOptions}</select></div>`).join("")}</div>
    </details>
    <div style="margin-top:12px"><button class="btn primary" id="nr-start" ${projects.length ? "" : "disabled"}>Start workflow</button> <span id="nr-err" class="err"></span></div>
  </div>
  <div class="card">
    <h2>Workflow runs</h2>
    ${list.length ? `<table><tr><th>Feature</th><th>Project</th><th>Status</th><th>Stage</th><th>Retries</th><th>Created</th></tr>
    ${list.map((r) => `<tr class="click" data-run="${r.id}"><td>${esc(r.featureRequest.slice(0, 90))}</td><td>${esc(r.projectName)}</td><td><span class="badge s-${r.status}">${r.status}</span></td><td>${r.stage}</td><td>${r.retries}</td><td class="muted">${new Date(r.createdAt).toLocaleString()}</td></tr>`).join("")}</table>` : `<p class="muted">No runs yet.</p>`}
  </div>`;
}

function selToModel(v) {
  if (!v) return undefined;
  const [provider, model] = v.split("|");
  return { provider, model };
}

function diffHtml(diff) {
  if (!diff) return `<p class="muted">No changes.</p>`;
  return `<pre class="diff">${diff.split("\n").map((l) => {
    const cls = l.startsWith("+") && !l.startsWith("+++") ? "add" : l.startsWith("-") && !l.startsWith("---") ? "del" : l.startsWith("@@") ? "hunk" : "";
    return `<span class="${cls}">${esc(l)}</span>`;
  }).join("\n")}</pre>`;
}

async function runDetail(id) {
  const r = await api(`/runs/${id}`);
  if (r.status === "running") timer = setInterval(() => state.runId === id && render(), 2000);
  const idx = META.stages.indexOf(r.stage);
  const terminal = ["completed", "failed", "rejected", "cancelled", "needs_human"].includes(r.status);
  const gate = r.stage === "AwaitingPlanApproval" ? "plan" : "merge";
  return `
  <p><a href="#" id="back">← All runs</a></p>
  <div class="card">
    <h2>${esc(r.featureRequest)}</h2>
    <p class="muted">${esc(r.projectName)} · <span class="badge s-${r.status}">${r.status}</span> · branch <code>${esc(r.branch)}</code> · retries ${r.retries}</p>
    <div class="timeline">${META.stages.map((s, i) => `<span class="${i < idx || r.status === "completed" ? "done" : i === idx && !terminal ? "now" : ""}">${s}</span>`).join("")}</div>
    ${r.error ? `<p class="err">${esc(r.error)}</p>` : ""}
    ${!terminal ? `<p><button class="btn danger" id="cancel">Cancel run</button></p>` : ""}
  </div>

  ${r.status === "waiting_approval" ? `
  <div class="card approval">
    <h2>🔒 Human approval required — ${gate === "plan" ? "requirements & plan" : "merge (code, tests, review)"}</h2>
    <label>Comment / feedback (required for “Request changes”)</label><textarea id="ap-comment"></textarea>
    <div style="margin-top:10px" class="row" ><div>
      <button class="btn primary" data-decision="approve">Approve</button>
      <button class="btn" data-decision="revise">Request changes</button>
      <button class="btn danger" data-decision="reject">Reject</button> <span id="ap-err" class="err"></span>
    </div></div>
  </div>` : ""}

  ${r.requirement ? `<div class="card"><h2>Requirement analysis</h2><p>${esc(r.requirement.user_story)}</p>
    <h3>Acceptance criteria</h3><ol>${r.requirement.acceptance_criteria.map((c) => `<li>${esc(c)}</li>`).join("")}</ol>
    ${r.requirement.assumptions.length ? `<h3>Assumptions</h3><ul>${r.requirement.assumptions.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>` : ""}
    ${r.requirement.open_questions.length ? `<h3>Open questions</h3><ul>${r.requirement.open_questions.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>` : ""}</div>` : ""}

  ${r.plan ? `<div class="card"><h2>Task plan</h2><table><tr><th>ID</th><th>Task</th><th>Files</th><th>Depends on</th></tr>
    ${r.plan.tasks.map((t) => `<tr><td>${esc(t.id)}</td><td><b>${esc(t.title)}</b><br><span class="muted">${esc(t.description)}</span></td><td>${t.files.map(esc).join("<br>")}</td><td>${t.depends_on.map(esc).join(", ")}</td></tr>`).join("")}</table></div>` : ""}

  ${r.gate ? `<div class="card"><h2>Quality gate — <span class="${r.gate.passed ? "pass" : "fail"}">${r.gate.passed ? "PASSED" : "FAILED"}</span></h2>
    <table>${r.gate.checks.map((c) => `<tr><td class="${c.passed ? "pass" : "fail"}">${c.passed ? "✔" : "✘"} ${esc(c.name)}</td><td class="muted">${esc(c.detail)}</td></tr>`).join("")}</table>
    ${r.gate.commands.map((c) => `<details><summary style="cursor:pointer;margin-top:6px">$ ${esc(c.command)} <span class="${c.exitCode ? "fail" : "pass"}">(exit ${c.exitCode}, ${c.durationMs} ms)</span></summary><pre>${esc(c.output)}</pre></details>`).join("")}</div>` : ""}

  ${r.review ? `<div class="card"><h2>Code review — ${esc(r.review.verdict)} · ${r.review.score}/10</h2>
    ${r.review.issues.length ? `<table>${r.review.issues.map((i) => `<tr><td><span class="badge ${i.severity === "critical" ? "fail" : ""}">${i.severity}</span></td><td>${esc(i.file ?? "")}</td><td>${esc(i.message)}</td></tr>`).join("")}</table>` : `<p class="muted">No issues.</p>`}</div>` : ""}

  ${r.debug.length ? `<div class="card"><h2>Debug iterations</h2>${r.debug.map((d, i) => `<h3>Retry ${i + 1}</h3><p><b>Root cause:</b> ${esc(d.root_cause)}</p><p><b>Fix:</b> ${esc(d.fix_instructions)}</p>`).join("")}</div>` : ""}

  ${r.violations.length ? `<div class="card"><h2>Guardrail violations (blocked)</h2><ul>${r.violations.map((v) => `<li class="fail">${esc(v)}</li>`).join("")}</ul></div>` : ""}

  ${r.diff !== undefined ? `<div class="card"><h2>Changes (${r.changedFiles.length} files)</h2>
    ${r.codingSummary ? `<p><b>CodingAgent:</b> ${esc(r.codingSummary)}</p>` : ""}${r.testingSummary ? `<p><b>TestingAgent:</b> ${esc(r.testingSummary)}</p>` : ""}${diffHtml(r.diff)}</div>` : ""}

  ${r.pr ? `<div class="card"><h2>Pull request</h2><p>${r.pr.url ? `<a href="${esc(r.pr.url)}" target="_blank" rel="noopener">${esc(r.pr.url)}</a>` : esc(r.pr.note)}</p><p class="muted">commit ${esc(r.pr.commit)}</p></div>` : ""}

  ${r.metrics ? `<div class="card"><h2>Evaluation metrics</h2><div class="grid">
    ${[["Requirement accuracy", pct(r.metrics.requirement_accuracy)], ["Planning quality", pct(r.metrics.planning_quality)], ["Test pass rate", pct(r.metrics.test_pass_rate)], ["Code quality", pct(r.metrics.code_quality)],
       ["Security violations", r.metrics.security_violations], ["Duration", `${r.metrics.workflow_duration_sec}s`], ["Agent time", `${r.metrics.agent_time_sec}s`], ["Retries", r.metrics.agent_retry_count],
       ["Tokens", r.metrics.total_tokens.toLocaleString()], ["Cost", `$${fmt(r.metrics.total_cost_usd, 4)}`]].map(([k, v]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`).join("")}</div></div>` : ""}

  <div class="card"><h2>Agent runs</h2><table><tr><th>Agent</th><th>Stage</th><th>Model</th><th>Tokens in/out</th><th>Cost</th><th>Time</th><th></th></tr>
    ${r.agentRuns.map((a) => `<tr><td>${a.agent}</td><td>${a.stage}</td><td>${esc(a.provider)}/${esc(a.model)}${a.fallbackUsed ? ' <span class="badge">fallback</span>' : ""}</td><td>${a.inputTokens}/${a.outputTokens}</td><td>$${fmt(a.costUsd, 4)}</td><td>${(a.durationMs / 1000).toFixed(1)}s</td><td class="${a.ok ? "pass" : "fail"}">${a.ok ? "✔" : esc(a.error)}</td></tr>`).join("")}</table></div>

  <div class="card"><h2>Execution log</h2><pre>${r.logs.map((l) => `<span class="log-${l.level}">${l.ts.slice(11, 19)} [${l.stage}] ${esc(l.message)}</span>`).join("\n")}</pre></div>`;
}

// ---------------- Projects ----------------
async function projectsView() {
  const list = await api("/projects");
  return `
  <div class="card"><h2>Register a project</h2>
    <p class="muted">Local git repository path or git URL. The repository must contain <code>ai-devflow.yaml</code>. Run <code>npm run demo:setup</code> for a sample at <code>data/demo/sample-api</code>.</p>
    <div class="row"><div style="flex:4"><input id="pj-source" placeholder="/path/to/repo or https://github.com/org/repo.git" /></div><div><button class="btn primary" id="pj-add">Register</button></div></div>
    <p id="pj-err" class="err"></p>
  </div>
  <div class="card"><h2>Validate an ai-devflow.yaml</h2><textarea id="vy-yaml" placeholder="paste YAML"></textarea><p><button class="btn" id="vy-btn">Validate</button></p><pre id="vy-out" class="hidden"></pre></div>
  ${list.map((p) => `<div class="card"><h2>${esc(p.name)} <span class="badge">${esc(p.config.language)} · ${esc(p.config.framework)}</span></h2>
    <p class="muted">${esc(p.repoPath)}</p>
    <div class="row">
      <div><h3>Commands</h3><pre>${["build_command", "test_command", "lint_command", "typecheck_command"].filter((k) => p.config[k]).map((k) => `${k.replace("_command", "")}: ${esc(p.config[k])}`).join("\n")}</pre></div>
      <div><h3>Guardrails</h3><pre>allowed: ${esc(p.config.workflow_settings.allowed_paths.join(", "))}\nmax retries: ${p.config.workflow_settings.max_retries}\nplan approval: ${p.config.workflow_settings.require_plan_approval}\nmerge approval: always</pre></div>
      <div><h3>LLM</h3><pre>${esc(JSON.stringify(p.config.llm, null, 1))}</pre></div>
    </div>
    <h3>Rules</h3><ul>${[...p.config.architecture_rules, ...p.config.security_rules].map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
    <button class="btn" data-reload="${p.id}">Reload config</button> <button class="btn danger" data-del-project="${p.id}">Remove</button></div>`).join("")}`;
}

// ---------------- Providers ----------------
async function providersView() {
  const list = await api("/providers");
  return `
  <div class="card"><h2>Add / update an AI provider</h2>
    <p class="muted">Any API: Anthropic (Claude), OpenAI, or any OpenAI-compatible endpoint (OpenRouter, DeepSeek, Groq, Ollama, vLLM, LM Studio…). Keys are AES-256-GCM encrypted and never returned.</p>
    <div class="row">
      <div><label>Name (referenced in ai-devflow.yaml)</label><input id="pv-name" placeholder="claude" /></div>
      <div><label>Type</label><select id="pv-type">${META.providerTypes.map((t) => `<option>${t}</option>`).join("")}</select></div>
      <div><label>Base URL (optional; required for openai-compatible)</label><input id="pv-url" placeholder="https://openrouter.ai/api/v1" /></div>
      <div><label>API key (blank = keep existing)</label><input id="pv-key" type="password" autocomplete="off" /></div>
    </div>
    <label>Models — one per line: <code>model-id, input $/1M, output $/1M</code></label>
    <textarea id="pv-models" placeholder="claude-opus-5-5, 4, 20&#10;claude-sonnet-5-5, 2, 10"></textarea>
    <p><button class="btn primary" id="pv-save">Save provider</button> <span id="pv-err" class="err"></span></p>
  </div>
  <div class="card"><h2>Registered providers</h2><table><tr><th>Name</th><th>Type</th><th>Base URL</th><th>Key</th><th>Models</th><th></th></tr>
  ${list.map((p) => `<tr><td><b>${esc(p.name)}</b></td><td>${p.type}</td><td class="muted">${esc(p.baseUrl ?? "default")}</td><td>${p.hasApiKey ? "🔐 stored" : "—"}</td>
    <td>${p.models.map((m) => `${esc(m.id)} <span class="muted">($${m.inputPrice ?? 0}/$${m.outputPrice ?? 0})</span>`).join("<br>")}</td>
    <td style="white-space:nowrap"><button class="btn" data-test="${p.id}">Test</button> <button class="btn" data-edit='${esc(JSON.stringify(p))}'>Edit</button> <button class="btn danger" data-del-provider="${p.id}">Delete</button><div id="t-${p.id}" class="muted"></div></td></tr>`).join("")}
  </table></div>`;
}

// ---------------- Evaluation ----------------
async function evaluationView() {
  const e = await api("/evaluation");
  const s = (o) => `<div class="grid">${[["Runs", o.runs], ["Success rate", pct(o.success_rate)], ["Requirement accuracy", pct(o.requirement_accuracy)], ["Planning quality", pct(o.planning_quality)],
    ["Test pass rate", pct(o.test_pass_rate)], ["Code quality", pct(o.code_quality)], ["Security violations", o.security_violations], ["Avg duration", o.avg_workflow_duration_sec === null ? "—" : `${o.avg_workflow_duration_sec}s`],
    ["Avg retries", fmt(o.avg_retry_count)], ["Needs human", o.needs_human], ["Total cost", `$${fmt(o.total_cost_usd, 4)}`]].map(([k, v]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`).join("")}</div>`;
  return `<div class="card"><h2>Overall</h2>${s(e.overall)}</div>
  ${Object.entries(e.byProject).map(([k, v]) => `<div class="card"><h2>Project: ${esc(k)}</h2>${s(v)}</div>`).join("")}
  <div class="card"><h2>Agent × model comparison</h2><table><tr><th>Agent · Model</th><th>Calls</th><th>Failures</th><th>Fallbacks</th><th>Avg latency</th><th>Tokens</th><th>Cost</th></tr>
  ${Object.entries(e.byModel).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v.calls}</td><td class="${v.failures ? "fail" : ""}">${v.failures}</td><td>${v.fallbacks}</td><td>${(v.avg_latency_ms / 1000).toFixed(1)}s</td><td>${v.tokens.toLocaleString()}</td><td>$${fmt(v.cost_usd, 4)}</td></tr>`).join("")}</table></div>`;
}

// ---------------- events ----------------
function bind() {
  const on = (sel, fn) => document.querySelectorAll(sel).forEach((el) => el.addEventListener("click", fn));
  on("[data-run]", (e) => go("runs", e.currentTarget.dataset.run));
  on("#back", (e) => (e.preventDefault(), go("runs")));
  on("#nr-start", async () => {
    try {
      const agents = {};
      document.querySelectorAll("[data-agent]").forEach((s) => s.value && (agents[s.dataset.agent] = selToModel(s.value)));
      const run = await api("/runs", { method: "POST", body: { projectId: $("#nr-project").value, featureRequest: $("#nr-feature").value, llm: { default: selToModel($("#nr-default").value), agents } } });
      go("runs", run.id);
    } catch (err) { $("#nr-err").textContent = err.message; }
  });
  on("[data-decision]", async (e) => {
    try {
      await api(`/runs/${state.runId}/decision`, { method: "POST", body: { decision: e.currentTarget.dataset.decision, comment: $("#ap-comment").value } });
      render();
    } catch (err) { $("#ap-err").textContent = err.message; }
  });
  on("#cancel", async () => { await api(`/runs/${state.runId}/cancel`, { method: "POST" }); render(); });
  on("#pj-add", async () => {
    try { await api("/projects", { method: "POST", body: { source: $("#pj-source").value } }); render(); } catch (err) { $("#pj-err").textContent = err.message; }
  });
  on("#vy-btn", async () => {
    const r = await api("/projects/validate", { method: "POST", body: { yaml: $("#vy-yaml").value } });
    const out = $("#vy-out"); out.classList.remove("hidden"); out.textContent = r.valid ? "✔ valid\n" + JSON.stringify(r.config, null, 2) : "✘ " + r.error;
  });
  on("[data-reload]", async (e) => { try { await api(`/projects/${e.currentTarget.dataset.reload}/reload`, { method: "POST" }); render(); } catch (err) { alert(err.message); } });
  on("[data-del-project]", async (e) => { if (confirm("Remove project from registry?")) { await api(`/projects/${e.currentTarget.dataset.delProject}`, { method: "DELETE" }); render(); } });
  on("[data-del-provider]", async (e) => { if (confirm("Delete provider?")) { await api(`/providers/${e.currentTarget.dataset.delProvider}`, { method: "DELETE" }); render(); } });
  on("[data-test]", async (e) => {
    const id = e.currentTarget.dataset.test; const out = $(`#t-${id}`); out.textContent = "testing…";
    const r = await api(`/providers/${id}/test`, { method: "POST" }); out.textContent = r.message; out.className = r.ok ? "pass" : "fail";
  });
  on("[data-edit]", (e) => {
    const p = JSON.parse(e.currentTarget.dataset.edit);
    $("#pv-name").value = p.name; $("#pv-type").value = p.type; $("#pv-url").value = p.baseUrl ?? ""; $("#pv-key").value = "";
    $("#pv-models").value = p.models.map((m) => [m.id, m.inputPrice ?? "", m.outputPrice ?? ""].join(", ")).join("\n");
    $("#pv-save").dataset.id = p.id; window.scrollTo(0, 0);
  });
  on("#pv-save", async (e) => {
    try {
      const models = $("#pv-models").value.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
        const [id, i, o] = l.split(",").map((x) => x.trim());
        return { id, inputPrice: i ? +i : undefined, outputPrice: o ? +o : undefined };
      });
      const body = { name: $("#pv-name").value.trim(), type: $("#pv-type").value, baseUrl: $("#pv-url").value.trim(), apiKey: $("#pv-key").value, models };
      const id = e.currentTarget.dataset.id;
      await api(id ? `/providers/${id}` : "/providers", { method: id ? "PUT" : "POST", body });
      render();
    } catch (err) { $("#pv-err").textContent = err.message; }
  });
}

document.querySelectorAll("#nav button").forEach((b) => b.addEventListener("click", () => go(b.dataset.view)));
api("/meta").then((m) => { META = m; $("#meta").textContent = `sandbox: ${m.sandbox}`; render(); });
