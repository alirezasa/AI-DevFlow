export type ProviderType = "anthropic" | "openai" | "openai-compatible" | "mock";
export const PROVIDER_TYPES: ProviderType[] = ["anthropic", "openai", "openai-compatible", "mock"];

export interface ModelInfo {
  id: string;
  /** USD per 1M tokens, used for cost tracking */
  inputPrice?: number;
  outputPrice?: number;
  contextWindow?: number;
}

/** Stored provider definition. The API key is only ever held encrypted. */
export interface ProviderRecord {
  id: string;
  name: string; // unique, referenced from ai-devflow.yaml and run overrides
  type: ProviderType;
  baseUrl?: string;
  apiKeyEnc?: string;
  models: ModelInfo[];
  createdAt: string;
}

export interface ChatRequest {
  system: string;
  prompt: string;
  maxTokens?: number;
}

export interface ChatResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
  model: string;
}

export interface LLMAdapter {
  chat(model: string, req: ChatRequest): Promise<ChatResult>;
}
