// Provider registry + runtime model resolution with fallback chain.
import { Collection, newId } from "../store.ts";
import { encrypt, decrypt } from "../crypto.ts";
import { createAdapter } from "./adapters.ts";
import type { ChatRequest, ChatResult, ModelInfo, ProviderRecord, ProviderType } from "./types.ts";
import { PROVIDER_TYPES } from "./types.ts";
import type { AgentName, ModelSelection, ProjectConfig } from "../config.ts";

export const providers = new Collection<ProviderRecord>("providers");

export interface ProviderInput {
  name: string;
  type: ProviderType;
  baseUrl?: string;
  apiKey?: string;
  models: ModelInfo[];
}

/** Public view: never exposes the key. */
export const publicProvider = (p: ProviderRecord) => {
  const { apiKeyEnc, ...rest } = p;
  return { ...rest, hasApiKey: Boolean(apiKeyEnc) };
};

export function upsertProvider(input: ProviderInput, id?: string): ProviderRecord {
  if (!PROVIDER_TYPES.includes(input.type)) throw new Error(`Unknown provider type: ${input.type}`);
  if (!/^[a-z0-9][a-z0-9-_]*$/i.test(input.name)) throw new Error("Provider name must be alphanumeric (dashes/underscores allowed)");
  const clash = providers.all().find((p) => p.name === input.name && p.id !== id);
  if (clash) throw new Error(`Provider name "${input.name}" already exists`);
  if (!input.models?.length) throw new Error("At least one model is required");
  const existing = id ? providers.get(id) : undefined;
  if (id && !existing) throw new Error("Provider not found");
  return providers.put({
    id: existing?.id ?? newId("prov"),
    name: input.name,
    type: input.type,
    baseUrl: input.baseUrl || undefined,
    // empty apiKey on update = keep existing key
    apiKeyEnc: input.apiKey ? encrypt(input.apiKey) : existing?.apiKeyEnc,
    models: input.models,
    createdAt: existing?.createdAt ?? new Date().toISOString(),
  });
}

export const findProvider = (name: string) => providers.all().find((p) => p.name === name);

export function ensureMockProvider() {
  if (!findProvider("mock")) upsertProvider({ name: "mock", type: "mock", models: [{ id: "mock-1", inputPrice: 0, outputPrice: 0 }] });
}

/** Run-level override, set when the workflow is started. */
export interface RunLLMOverrides {
  default?: ModelSelection;
  agents?: Partial<Record<AgentName, ModelSelection>>;
}

/** Resolution order: run override (agent) > run override (default) > project (agent) > project default > platform default. */
export function resolveModel(agent: AgentName, cfg: ProjectConfig, run: RunLLMOverrides = {}): ModelSelection {
  const sel =
    run.agents?.[agent] ?? run.default ?? cfg.llm.agents[agent] ?? cfg.llm.default ?? platformDefault();
  return { ...sel, fallback: sel.fallback ?? [] };
}

function platformDefault(): ModelSelection {
  const p = process.env.DEVFLOW_DEFAULT_PROVIDER ?? "mock";
  const m = process.env.DEVFLOW_DEFAULT_MODEL ?? findProvider(p)?.models[0]?.id ?? "mock-1";
  return { provider: p, model: m, fallback: [] };
}

export interface LLMCallResult extends ChatResult {
  provider: string;
  costUsd: number;
  attempts: { provider: string; model: string; error?: string }[];
}

/** Calls the selected model, walking the fallback chain on failure. */
export async function callLLM(sel: ModelSelection, req: ChatRequest): Promise<LLMCallResult> {
  const chain = [`${sel.provider}/${sel.model}`, ...(sel.fallback ?? [])];
  const attempts: LLMCallResult["attempts"] = [];
  for (const ref of chain) {
    const slash = ref.indexOf("/");
    const [pname, model] = [ref.slice(0, slash), ref.slice(slash + 1)];
    const p = findProvider(pname);
    if (!p) {
      attempts.push({ provider: pname, model, error: "provider not registered" });
      continue;
    }
    try {
      const key = p.apiKeyEnc ? decrypt(p.apiKeyEnc) : "";
      const res = await createAdapter(p, key).chat(model, req);
      const info = p.models.find((m) => m.id === model);
      const costUsd = ((info?.inputPrice ?? 0) * res.inputTokens + (info?.outputPrice ?? 0) * res.outputTokens) / 1e6;
      attempts.push({ provider: pname, model });
      return { ...res, provider: pname, costUsd, attempts };
    } catch (e) {
      attempts.push({ provider: pname, model, error: (e as Error).message });
    }
  }
  throw new Error(`All models failed: ${attempts.map((a) => `${a.provider}/${a.model}: ${a.error}`).join("; ")}`);
}

export async function testProvider(id: string): Promise<{ ok: boolean; message: string }> {
  const p = providers.get(id);
  if (!p) return { ok: false, message: "not found" };
  try {
    const res = await createAdapter(p, p.apiKeyEnc ? decrypt(p.apiKeyEnc) : "").chat(p.models[0].id, {
      system: "Reply with the single word: pong",
      prompt: "ping",
      maxTokens: 1024,
    });
    return { ok: true, message: `OK (${res.model}): ${res.text.slice(0, 60)}` };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}
