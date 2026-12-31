import { randomUUID } from 'node:crypto';
import type { SqliteDb } from '../db/client';
import { config } from '../config';
import { endOfDay, sleep, startOfDay } from '../time';
import { logJson } from '../logger';
import { estimateTokens } from './json';
import type { LlmBackend, LlmChatRequest, LlmChatResponse } from './types';
import { createMockBackend } from './mock';

export class LlmError extends Error {
  readonly layer: string;
  constructor(layer: string, message: string) {
    super(message);
    this.name = 'LlmError';
    this.layer = layer;
  }
}

export class OpenAiCompatBackend implements LlmBackend {
  name = 'openai-compat';
  model: string;
  constructor(
    private opts: {
      baseUrl: string;
      apiKey: string;
      model: string;
      timeoutMs: number;
      thinkingOffJson: string;
      inputPricePerM: number;
      outputPricePerM: number;
    },
  ) {
    this.model = opts.model;
  }

  async chat(req: LlmChatRequest): Promise<LlmChatResponse> {
    const started = Date.now();
    const body: Record<string, unknown> = {
      model: this.model,
      messages: [
        { role: 'system', content: req.system },
        { role: 'user', content: req.user },
      ],
      temperature: req.temperature,
      max_tokens: req.maxTokens ?? 200,
      stream: false,
    };
    if (req.json !== false) body.response_format = { type: 'json_object' };
    try {
      const thinking = JSON.parse(this.opts.thinkingOffJson || '{}') as Record<string, unknown>;
      Object.assign(body, thinking);
    } catch {
      // 配置非法时不发送思考参数
    }
    let res: Response;
    try {
      res = await fetch(`${this.opts.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.opts.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.opts.timeoutMs),
      });
    } catch (err) {
      throw new LlmError(req.layer, `network_error: ${(err as Error).message}`);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new LlmError(req.layer, `http_${res.status}: ${text.slice(0, 200)}`);
    }
    const data = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      model?: string;
    };
    const text = data.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || text.trim().length === 0) {
      throw new LlmError(req.layer, 'empty_response');
    }
    const promptTokens = data.usage?.prompt_tokens ?? estimateTokens(req.system + req.user);
    const completionTokens = data.usage?.completion_tokens ?? estimateTokens(text);
    return {
      text,
      promptTokens,
      completionTokens,
      latencyMs: Date.now() - started,
      model: data.model ?? this.model,
    };
  }
}

export interface LlmCallLogRow {
  id: string;
  ts: number;
  layer: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  costCny: number;
  latencyMs: number;
  ok: number;
}

export class LlmClient {
  readonly backend: LlmBackend;
  readonly model: string;
  readonly personaId: string | null;
  readonly dailyCostCapCny: number;
  private retries: number;
  private inputPrice: number;
  private outputPrice: number;
  /** 可注入时钟（模拟/测试用）；默认 Date.now */
  clock: () => number = () => Date.now();

  constructor(
    private sqlite: SqliteDb | null,
    opts?: {
      backend?: LlmBackend;
      retries?: number;
      inputPricePerM?: number;
      outputPricePerM?: number;
      clock?: () => number;
      personaId?: string;
      dailyCostCapCny?: number;
    },
  ) {
    this.backend = opts?.backend ?? createDefaultBackend();
    this.model = this.backend.model;
    this.retries = opts?.retries ?? config.llm.retries;
    this.inputPrice = opts?.inputPricePerM ?? config.llm.inputPricePerM;
    this.outputPrice = opts?.outputPricePerM ?? config.llm.outputPricePerM;
    if (opts?.clock) this.clock = opts.clock;
    this.personaId = opts?.personaId ?? null;
    this.dailyCostCapCny = opts?.dailyCostCapCny ?? 0;
  }

  getTodayCost(): number {
    if (!this.sqlite) return 0;
    const now = this.clock();
    const row = this.sqlite
      .prepare(
        `SELECT COALESCE(SUM(cost_cny), 0) AS cost FROM llm_calls
         WHERE ts >= ? AND ts < ? AND (? IS NULL OR persona_id = ?)`,
      )
      .get(startOfDay(now), endOfDay(now), this.personaId, this.personaId) as { cost: number };
    return Number(row.cost);
  }

  costCapReached(): boolean {
    if (this.dailyCostCapCny <= 0) return false;
    return this.getTodayCost() >= this.dailyCostCapCny;
  }

  get providerName(): string {
    return this.backend.name;
  }

  async chat(req: LlmChatRequest): Promise<LlmChatResponse> {
    if (this.costCapReached()) {
      logJson('warn', 'llm_cost_cap_reached', {
        personaId: this.personaId,
        layer: req.layer,
        todayCost: this.getTodayCost(),
        cap: this.dailyCostCapCny,
      });
      throw new LlmError(req.layer, 'cost_cap_exceeded');
    }
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      const started = Date.now();
      try {
        const res = await this.backend.chat(req);
        this.record(req.layer, res, Date.now() - started, true);
        return res;
      } catch (err) {
        lastError = err;
        this.record(
          req.layer,
          {
            text: '',
            promptTokens: estimateTokens(req.system + req.user),
            completionTokens: 0,
            latencyMs: Date.now() - started,
            model: this.model,
          },
          Date.now() - started,
          false,
        );
        if (attempt < this.retries) await sleep(300);
      }
    }
    throw lastError instanceof Error ? lastError : new LlmError(req.layer, 'unknown_error');
  }

  private record(layer: string, res: LlmChatResponse, latencyMs: number, ok: boolean): void {
    if (!this.sqlite) return;
    const cost =
      (res.promptTokens / 1_000_000) * this.inputPrice +
      (res.completionTokens / 1_000_000) * this.outputPrice;
    try {
      this.sqlite
        .prepare(
          `INSERT INTO llm_calls (id, ts, layer, model, prompt_tokens, completion_tokens, cost_cny, latency_ms, ok, persona_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          `llm-${randomUUID()}`,
          this.clock(),
          layer,
          res.model || this.model,
          res.promptTokens,
          res.completionTokens,
          Math.round(cost * 1e6) / 1e6,
          latencyMs,
          ok ? 1 : 0,
          this.personaId,
        );
    } catch {
      // 记账失败不阻断主流程
    }
  }
}

export function createDefaultBackend(): LlmBackend {
  if (config.llm.provider === 'mock') {
    return createMockBackend({ model: config.llm.model });
  }
  if (!config.llm.apiKey) {
    throw new Error('LLM_PROVIDER 不是 mock，但 LLM_API_KEY 为空；请在 .env 中配置');
  }
  return new OpenAiCompatBackend({
    baseUrl: config.llm.baseUrl,
    apiKey: config.llm.apiKey,
    model: config.llm.model,
    timeoutMs: config.llm.timeoutMs,
    thinkingOffJson: config.llm.thinkingOffJson,
    inputPricePerM: config.llm.inputPricePerM,
    outputPricePerM: config.llm.outputPricePerM,
  });
}
