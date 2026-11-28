// One adapter per provider type, all behind the same LLMAdapter interface.
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import type { ChatRequest, ChatResult, LLMAdapter, ProviderRecord } from "./types.ts";
import { mockRespond } from "./mock.ts";

class AnthropicAdapter implements LLMAdapter {
  private client: Anthropic;
  constructor(apiKey: string, baseUrl?: string) {
    this.client = new Anthropic({ apiKey, baseURL: baseUrl || undefined });
  }
  async chat(model: string, req: ChatRequest): Promise<ChatResult> {
    // Streaming avoids HTTP timeouts on long outputs (e.g. CodingAgent writing whole files).
    // Server-side fallbacks re-run a refused request on a suitable model inside the same call.
    const stream = this.client.beta.messages.stream({
      model,
      max_tokens: req.maxTokens ?? 64000,
      system: req.system,
      messages: [{ role: "user", content: req.prompt }],
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    const msg = await stream.finalMessage();
    if (msg.stop_reason === "refusal") throw new Error(`Model refused the request (${model})`);
    if (msg.stop_reason === "max_tokens") throw new Error(`Output truncated at max_tokens (${model})`);
    const text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    return { text, inputTokens: msg.usage.input_tokens, outputTokens: msg.usage.output_tokens, model: msg.model };
  }
}

class OpenAIAdapter implements LLMAdapter {
  private client: OpenAI;
  constructor(apiKey: string, baseUrl?: string) {
    this.client = new OpenAI({ apiKey: apiKey || "not-needed", baseURL: baseUrl || undefined });
  }
  async chat(model: string, req: ChatRequest): Promise<ChatResult> {
    const res = await this.client.chat.completions.create({
      model,
      max_completion_tokens: req.maxTokens ?? 16000,
      messages: [
        { role: "system", content: req.system },
        { role: "user", content: req.prompt },
      ],
    });
    const choice = res.choices[0];
    if (choice?.finish_reason === "length") throw new Error(`Output truncated (${model})`);
    return {
      text: choice?.message?.content ?? "",
      inputTokens: res.usage?.prompt_tokens ?? 0,
      outputTokens: res.usage?.completion_tokens ?? 0,
      model: res.model ?? model,
    };
  }
}

class MockAdapter implements LLMAdapter {
  async chat(model: string, req: ChatRequest): Promise<ChatResult> {
    const text = mockRespond(req);
    return { text, inputTokens: Math.ceil((req.system.length + req.prompt.length) / 4), outputTokens: Math.ceil(text.length / 4), model };
  }
}

export function createAdapter(p: ProviderRecord, apiKey: string): LLMAdapter {
  switch (p.type) {
    case "anthropic":
      return new AnthropicAdapter(apiKey, p.baseUrl);
    case "openai":
      return new OpenAIAdapter(apiKey, p.baseUrl);
    case "openai-compatible":
      if (!p.baseUrl) throw new Error(`Provider "${p.name}" (openai-compatible) requires baseUrl`);
      return new OpenAIAdapter(apiKey, p.baseUrl);
    case "mock":
      return new MockAdapter();
  }
}
