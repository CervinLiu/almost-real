import {
  DecideRawSchema,
  type AntiDesignKind,
  type Decision,
  type Mask,
  type Perception,
  type Relation,
  type Stage,
} from '@almost-real/shared';
import { stageInfo } from '@almost-real/shared';
import type { LlmClient } from '../llm/client';
import { extractJson } from '../llm/json';
import { buildDecideSystem, buildDecideUser, type DecidePromptInput } from '../llm/prompts';
import { computeDelaySeconds, humanBaseDelaySeconds } from './delay';
import { isInCooldown } from '../state/mood';
import { seededRng } from '../rng';

const SARCASTIC_BY_STAGE: Mask[] = ['冷淡', '阴阳', '反话', '过度具体', '客气'];

export interface DecisionResult {
  decision: Decision;
  generatedBy: 'llm' | 'mock' | 'fallback';
  attempts: number;
}

export interface DecisionDeps {
  llm: Pick<LlmClient, 'chat' | 'providerName'>;
  temperature?: number;
  maxTokens?: number;
}

function legalMaskForStage(mask: Mask, stage: Stage): Mask {
  if (mask === '沉默') return stage <= 1 ? '沉默' : '冷淡';
  if (stage < 1 && ['阴阳', '反话', '过度具体', '第三方投射'].includes(mask)) return '冷淡';
  if (stage < 2 && ['反话', '过度具体', '第三方投射'].includes(mask)) return '冷淡';
  if (stage < 3 && mask === '撒娇') return '客气';
  return mask;
}

export function normalizeDecision(
  raw: ReturnType<typeof DecideRawSchema.parse>,
  input: DecidePromptInput,
  antiDesign: AntiDesignKind | null,
): Decision {
  const stage = input.stage;
  const info = stageInfo(stage);
  let mask = raw.mask;
  let intent = raw.intent;
  let bubbleCount = raw.bubble_count;
  let targetLength = raw.target_length;
  const mustNotAnswer = raw.must_not_answer;
  const willReply = raw.will_reply;
  let anti: AntiDesignKind | null = null;

  if (!willReply) {
    mask = '沉默';
    bubbleCount = 1;
    targetLength = 'short';
  } else {
    mask = legalMaskForStage(mask, stage);
    if (antiDesign) {
      anti = antiDesign;
      if (antiDesign === 'boring') {
        intent = '随便回一句 没有潜台词';
        mask = legalMaskForStage('直接', stage);
        bubbleCount = 1;
        targetLength = 'short';
      } else if (antiDesign === 'missed_joke') {
        intent = '没接住 随便应一下';
        mask = legalMaskForStage('直接', stage);
        bubbleCount = 1;
        targetLength = 'short';
      } else if (antiDesign === 'misremember') {
        intent = '把一件小事记错了 自然地说出来 别解释';
        targetLength = 'short';
      } else if (antiDesign === 'topic_switch') {
        intent = '突然换个话题 不解释';
        bubbleCount = 1;
        targetLength = 'short';
      }
    }
  }

  const delaySeconds = input.allowLongDelay
    ? Math.round(Math.min(28800, Math.max(5, raw.delay_seconds)))
    : computeDelaySeconds(raw.delay_seconds, {
        stageFactor: info.delayFactor,
        irritation: input.mood.irritation,
        cooldown: isInCooldown(input.mood, input.now),
      });

  const forbidden = new Set(raw.forbidden);
  if (stage < 3) {
    for (const w of ['宝', '想你', '亲亲', '嗯呐']) forbidden.add(w);
  }
  if (input.mood.sarcasmStage > 0 || ['阴阳', '反话', '过度具体', '客气', '冷淡'].includes(mask)) {
    for (const w of ['其实', '不过', '开玩笑', '别当真']) forbidden.add(w);
  }
  if (mustNotAnswer) {
    // 规则层兜底：不回答时最多 1 条
    bubbleCount = Math.min(bubbleCount, 2);
  }

  return {
    saw: raw.saw,
    willReply,
    delaySeconds,
    moodDelta: raw.mood_delta,
    sarcasmStage: input.mood.sarcasmStage,
    intent,
    mask,
    bubbleCount: Math.max(1, Math.min(3, bubbleCount)),
    targetLength,
    forbidden: [...forbidden].slice(0, 16),
    mustNotAnswer,
    callback: raw.callback,
    interestHint: raw.interest_hint,
    antiDesign: anti,
    propensity: raw.propensity,
    goalServed: raw.goal_served,
    reason: raw.reason,
  };
}

export function fallbackIntent(
  perception: Perception,
  stage: Stage,
): { intent: string; mask: Mask; bubbleCount: number; targetLength: 'short' | 'mid' } {
  const intro = `${stage}阶段`;
  if (
    /(是不是|是)\s*(AI|ai|机器人|人工智能|数字人|虚拟)|你是不是机器人|你是AI|你是ai/u.test(perception.text)
  ) {
    return { intent: '反问他 不承认 不解释', mask: '直接', bubbleCount: 1, targetLength: 'short' };
  }
  if (perception.regionMentions.some((m) => m.resolution === 'ambiguous')) {
    return { intent: '反问他指的是哪个', mask: '直接', bubbleCount: 1, targetLength: 'short' };
  }
  if (perception.regionMentions.some((m) => m.resolution === 'other')) {
    return { intent: '说没去过 远', mask: '直接', bubbleCount: 1, targetLength: 'short' };
  }
  if (perception.deepInterestHits.length > 0) {
    return { intent: '用行话接 比他懂', mask: '直接', bubbleCount: 1, targetLength: 'mid' };
  }
  if (perception.shallowInterestHits.length > 0) {
    return { intent: '能聊 多问一句', mask: '直接', bubbleCount: 1, targetLength: 'short' };
  }
  if (/(冰水|咖啡|聊过|记不清|那次.*说了|说过啥|加什么|更伤胃)/u.test(perception.text)) {
    return { intent: '按记得的说 记不清就说记不清', mask: '直接', bubbleCount: 1, targetLength: 'mid' };
  }
  if (stage >= 3 && perception.mentionsOtherWoman) {
    return { intent: '让他知道我不高兴 但不承认', mask: '冷淡', bubbleCount: 2, targetLength: 'mid' };
  }
  if (stage >= 3 && perception.mentionsOtherWoman === false && perception.mentionComparison) {
    return { intent: '让他知道我不高兴 但不承认', mask: '反话', bubbleCount: 1, targetLength: 'mid' };
  }
  return {
    intent: perception.question ? '简短回应 不展开' : `${intro} 简短接话 可以反问`,
    mask: '直接',
    bubbleCount: 1,
    targetLength: 'short',
  };
}

export function fallbackDecision(input: DecidePromptInput, rng: () => number): Decision {
  const stage = input.stage;
  const info = stageInfo(stage);
  const base = fallbackIntent(input.perception, stage);
  let mask: Mask = base.mask;
  if (input.mood.irritation > 0.25 && stage >= 2) {
    mask = stage >= 3 ? SARCASTIC_BY_STAGE[Math.min(4, Math.floor(input.mood.sarcasmStage))]! : '冷淡';
    if (mask === '撒娇') mask = '冷淡';
  }
  if (stage < 2 && ['阴阳', '反话', '过度具体', '第三方投射'].includes(mask)) mask = '冷淡';
  const delay = computeDelaySeconds(humanBaseDelaySeconds(rng), {
    stageFactor: info.delayFactor,
    irritation: input.mood.irritation,
    cooldown: isInCooldown(input.mood, input.now),
  });
  const forbidden = ['AI', '吃醋', '嫉妒', '在意', '不开心', '生气'];
  if (stage < 3) forbidden.push('宝', '想你', '亲亲', '嗯呐');
  return {
    saw: true,
    willReply: true,
    delaySeconds: delay,
    moodDelta: { valence: 0, arousal: 0 },
    sarcasmStage: input.mood.sarcasmStage,
    intent: base.intent,
    mask,
    bubbleCount: base.bubbleCount,
    targetLength: base.targetLength,
    forbidden,
    mustNotAnswer: perceptionDeniesAnswer(input.perception),
    callback: null,
    interestHint: input.perception.deepInterestHits[0] ?? input.perception.shallowInterestHits[0] ?? null,
    antiDesign: null,
  };
}

function perceptionDeniesAnswer(perception: Perception): boolean {
  return (
    /(是不是|是)\s*(AI|ai|机器人|人工智能|数字人|虚拟)/u.test(perception.text) ||
    perception.regionMentions.some((m) => m.resolution === 'ambiguous')
  );
}

export async function makeDecision(
  deps: DecisionDeps,
  input: DecidePromptInput,
  opts: { antiDesign: AntiDesignKind | null; rng?: () => number },
): Promise<DecisionResult> {
  const generatedBy: DecisionResult['generatedBy'] = deps.llm.providerName === 'mock' ? 'mock' : 'llm';
  const system = buildDecideSystem(input);
  let user = buildDecideUser(input);
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await deps.llm.chat({
        layer: 'decide',
        system,
        user,
        temperature: deps.temperature ?? 0.2,
        maxTokens: deps.maxTokens ?? 200,
        json: true,
      });
      const parsed = extractJson(res.text);
      if (parsed === null) throw new Error('decide_json_parse_failed');
      const raw = DecideRawSchema.parse(parsed);
      return {
        decision: normalizeDecision(raw, input, opts.antiDesign),
        generatedBy,
        attempts: attempt,
      };
    } catch (err) {
      lastError = err;
      if (attempt === 1) {
        user = `${user}\n【上次输出】不是合法 JSON 或字段不合规，请只输出严格 JSON，不要解释。`;
      }
    }
  }
  void lastError;
  const rng = opts.rng ?? seededRng('fallback-decision', input.userText, input.now);
  return { decision: fallbackDecision(input, rng), generatedBy: 'fallback', attempts: 2 };
}

export function validateDecision(decision: Decision, relation: Relation): string[] {
  const problems: string[] = [];
  if (decision.bubbleCount < 1 || decision.bubbleCount > 3) problems.push('bubble_count');
  if (decision.delaySeconds < 5 || decision.delaySeconds > 28800) problems.push('delay_seconds');
  if (relation.stage < 3 && decision.mask === '撒娇') problems.push('mask_stage');
  return problems;
}
