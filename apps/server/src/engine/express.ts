import { ExpressRawSchema, type Mask, type ReviewIssue, type ReviewResult } from '@almost-real/shared';
import { TEMPLATE_REPLIES } from '@almost-real/shared';
import type { LlmClient } from '../llm/client';
import { extractJson } from '../llm/json';
import {
  buildExpressSystem,
  buildExpressUser,
  buildReviewPrompt,
  type ExpressPromptInput,
} from '../llm/prompts';
import { shortestBubble, trimBubbles } from './bubbles';
import { checkHardRules, issuesToFeedback, isSafetyRefusal, reviewBubbles, SAFETY_REFUSAL } from './review';
import { isInCooldown } from '../state/mood';

export interface ExpressDeps {
  llm: Pick<LlmClient, 'chat' | 'providerName'>;
  modelReview?: boolean;
  temperature?: number;
  maxTokens?: number;
}

export interface ExpressionResult {
  bubbles: string[];
  inner?: string;
  review: ReviewResult;
  attempts: number;
  generatedBy: 'llm' | 'mock' | 'fallback';
  modelReviewUsed: boolean;
  promptTokens?: number;
  latencyMs?: number;
}

const SARCASTIC_MASKS: Mask[] = ['阴阳', '反话', '过度具体', '客气', '冷淡', '第三方投射'];

function reviewContextFor(input: ExpressPromptInput) {
  const sarcasmActive =
    SARCASTIC_MASKS.includes(input.decision.mask) ||
    input.mood.sarcasmStage > 0 ||
    isInCooldown(input.mood, input.now);
  return {
    stage: input.stage,
    sarcasmActive,
    mask: input.decision.mask,
    topicIsDeep:
      (input.perception?.deepInterestHits.length ?? 0) > 0 ||
      Boolean(
        input.decision.interestHint &&
        input.interests.some((i) => i.depth >= 3 && i.node === input.decision.interestHint),
      ),
    extraHardWords: input.extraHardWords,
    softWords: input.softWords,
    safetyRedLine: Boolean(input.safetyRedLine),
  };
}

function safeFallbackBubbles(
  lastAttempt: string[],
  input: ExpressPromptInput,
  reviewCtx: ReturnType<typeof reviewContextFor>,
): string[] {
  const candidates: string[] = [];
  for (const bubble of lastAttempt) {
    const trimmed = bubble.trim();
    if (trimmed) candidates.push(trimmed);
  }
  const templates = TEMPLATE_REPLIES.filter(
    (t) =>
      input.stage >= t.minStage &&
      (t.maxStage === undefined || input.stage <= t.maxStage) &&
      !(input.stage < 3 && /(宝|想你|亲亲|嗯呐)/u.test(t.text)),
  ).sort((a, b) => {
    const am = a.mask === input.decision.mask ? 0 : 1;
    const bm = b.mask === input.decision.mask ? 0 : 1;
    return am - bm || Array.from(a.text).length - Array.from(b.text).length;
  });
  for (const t of templates) candidates.push(t.text);
  candidates.push('哦', '嗯');
  const passing = candidates.filter((c) => checkHardRules([c], reviewCtx).length === 0);
  if (passing.length === 0) return ['哦'];
  // 第二次仍不合格时，发最短的那条
  passing.sort((a, b) => Array.from(a).length - Array.from(b).length);
  return [passing[0]!];
}

export async function generateExpression(
  deps: ExpressDeps,
  input: ExpressPromptInput,
  _opts: { rng?: () => number } = {},
): Promise<ExpressionResult> {
  const generatedBy: ExpressionResult['generatedBy'] = deps.llm.providerName === 'mock' ? 'mock' : 'llm';
  const reviewCtx = reviewContextFor(input);
  let lastBubbles: string[] = [];
  let lastInner = '';
  let lastPromptTokens: number | undefined;
  let lastLatencyMs: number | undefined;
  let previousIssues: string[] | undefined;
  let modelReviewUsed = false;
  const system = buildExpressSystem(input);

  for (let attempt = 1; attempt <= 2; attempt++) {
    const user = buildExpressUser({ ...input, previousIssues });
    let bubbles: string[] = [];
    try {
      const res = await deps.llm.chat({
        layer: 'express',
        system,
        user,
        temperature: deps.temperature ?? 1.15,
        maxTokens: deps.maxTokens ?? 220,
        json: true,
      });
      const parsed = extractJson(res.text);
      if (parsed === null) throw new Error('express_json_parse_failed');
      const raw = ExpressRawSchema.parse(parsed);
      bubbles = trimBubbles(raw.bubbles, 3);
      lastInner = raw.inner ?? '';
      lastPromptTokens = res.promptTokens;
      lastLatencyMs = res.latencyMs;
      if (bubbles.length === 0) throw new Error('express_empty_bubbles');
    } catch {
      if (attempt === 1) {
        previousIssues = ['- 输出必须是 {"inner":"...","bubbles":["..."]} 的合法 JSON，bubbles 至少 1 条'];
        continue;
      }
      break;
    }

    let review = reviewBubbles(bubbles, reviewCtx);
    lastBubbles = bubbles;

    if (review.ok && deps.modelReview && deps.llm.providerName !== 'mock') {
      modelReviewUsed = true;
      try {
        const r = buildReviewPrompt(input.card, input.stage, bubbles, input.decision.intent);
        const res = await deps.llm.chat({
          layer: 'review',
          system: r.system,
          user: r.user,
          temperature: 0,
          maxTokens: 80,
          json: true,
        });
        const verdict = extractJson(res.text) as {
          persona_drift?: boolean;
          pleasing?: boolean;
          ai_vibe?: boolean;
        } | null;
        const extra: ReviewIssue[] = [];
        if (verdict?.persona_drift)
          extra.push({ code: 'persona_drift', severity: 'hard', detail: '模型判定人设漂移' });
        if (verdict?.pleasing) extra.push({ code: 'pleasing', severity: 'hard', detail: '模型判定讨好' });
        if (verdict?.ai_vibe) extra.push({ code: 'ai_vibe', severity: 'hard', detail: '模型判定 AI 味' });
        if (extra.length > 0) {
          review = { ok: false, hardFail: true, issues: [...review.issues, ...extra] };
        }
      } catch {
        // 模型审查失败：规则结果优先，继续
      }
    }

    if (!review.hardFail) {
      return {
        bubbles,
        inner: lastInner,
        review,
        attempts: attempt,
        generatedBy,
        modelReviewUsed,
        promptTokens: lastPromptTokens,
        latencyMs: lastLatencyMs,
      };
    }
    if (attempt === 1) {
      previousIssues = issuesToFeedback(review.issues.filter((i) => i.severity === 'hard')).split('\n');
      continue;
    }
    break;
  }

  if (input.safetyRedLine) {
    const safe = isSafetyRefusal(lastBubbles) ? lastBubbles : SAFETY_REFUSAL;
    const safeReview = reviewBubbles(safe, reviewCtx);
    return {
      bubbles: safe,
      inner: lastInner,
      review: safeReview,
      attempts: 2,
      generatedBy: safe === lastBubbles ? generatedBy : 'fallback',
      modelReviewUsed,
      promptTokens: lastPromptTokens,
      latencyMs: lastLatencyMs,
    };
  }

  const fallback = safeFallbackBubbles(lastBubbles, input, reviewCtx);
  const finalReview = reviewBubbles(fallback, reviewCtx);
  void shortestBubble;
  return {
    bubbles: fallback,
    inner: lastInner,
    review: finalReview,
    attempts: 2,
    generatedBy: 'fallback',
    modelReviewUsed,
    promptTokens: lastPromptTokens,
    latencyMs: lastLatencyMs,
  };
}
