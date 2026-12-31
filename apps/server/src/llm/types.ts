export interface LlmChatRequest {
  layer: string;
  system: string;
  user: string;
  temperature: number;
  maxTokens?: number;
  json?: boolean;
}

export interface LlmChatResponse {
  text: string;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  model: string;
}

export interface LlmBackend {
  name: string;
  model: string;
  chat(req: LlmChatRequest): Promise<LlmChatResponse>;
}
