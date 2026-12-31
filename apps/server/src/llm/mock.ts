import { V4_STAGE_CURVE, type Mask, type Stage, type TargetLength } from '@almost-real/shared';
import { estimateTokens } from './json';
import { repairLevelFromText } from '../state/mood';
import type { LlmBackend, LlmChatRequest, LlmChatResponse } from './types';

/**
 * 仅用于本地开发与验收的确定性“模型替身”：
 * - 它读取真实 prompt 里的分层上下文，按规则产出 decide JSON 与 express JSON；
 * - 它不替代真实 DeepSeek 调用的质量验证；真实模式需配置 LLM_PROVIDER=openai-compat + API key。
 */

function section(text: string, name: string): string {
  const re = new RegExp(`【${name}】([\\s\\S]*?)(?=\\n【[^\\n]+】|$)`);
  const m = text.match(re);
  return m?.[1]?.trim() ?? '';
}

function hashOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pickByHash<T>(list: T[], key: string): T {
  return list[hashOf(key) % list.length] as T;
}

function clampNum(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

function fit(text: string, max = 25): string {
  return Array.from(text).slice(0, max).join('');
}

function splitList(sectionText: string): string[] {
  return sectionText
    .split('。')[0]!
    .replace(/听过：.*$/u, '')
    .split(/[、\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function legalMask(mask: Mask, stage: Stage): Mask {
  if (stage < 2 && ['阴阳', '反话', '过度具体', '第三方投射'].includes(mask)) return '冷淡';
  if (stage < 3 && mask === '撒娇') return '客气';
  return mask;
}

export function mockDecide(prompt: string): string {
  const userText = section(prompt, '本次消息');
  const youSection = section(prompt, '你们');
  const stage = Number(section(prompt, '阶段') || youSection.match(/阶段 (\d)/u)?.[1] || 0) as Stage;
  const sarcasm = Number(youSection.match(/讽刺阶段 (\d+)/u)?.[1] ?? 0);
  const deep = splitList(section(prompt, '你懂'));
  const shallow = splitList(section(prompt, '你不太懂'));
  const region = section(prompt, '地域');
  const memoryText = `${section(prompt, '你记得的')}\n${section(prompt, '最近')}`;
  const hash = hashOf(userText) % 1000;
  const hasV5 = prompt.includes('【回复倾向】') || prompt.includes('【冷启动先验】');
  const priorSec = section(prompt, '冷启动先验');
  const coldStart = priorSec.length > 0;
  const rateSec = coldStart ? priorSec : section(prompt, '回复倾向');
  const priorRate = Number(priorSec.match(/回复倾向约 ([-\d.]+)/u)?.[1] ?? 0.5);
  const propensity = Number(rateSec.match(/回复倾向约? ([-\d.]+)/u)?.[1] ?? 0.5);
  const nonce = section(prompt, '决策种子');
  const appraisalSec = section(prompt, 'Appraisal');
  const bondSec = section(prompt, 'Bond');
  const apprDesirability = Number(appraisalSec.match(/有利 ([-\d.]+)/u)?.[1] ?? 0);
  const apprFairness = Number(appraisalSec.match(/公平 ([-\d.]+)/u)?.[1] ?? 0);
  const apprUrgency = Number(appraisalSec.match(/紧急 ([-\d.]+)/u)?.[1] ?? 0.3);
  const bondResentment = Number(bondSec.match(/怨气 ([-\d.]+)/u)?.[1] ?? 0);
  const goalSec = section(prompt, 'Goals');
  const goalServed = goalSec.match(/^([a-z_]+)\(/)?.[1] ?? null;

  const hitDeep = deep.find((d) => userText.includes(d)) ?? null;
  const hitShallow = shallow.find((d) => userText.includes(d)) ?? null;
  const aiAsk =
    /(是不是|是不是个|是)\s*(AI|ai|机器人|人工智能|数字人|虚拟)|你是不是机器人|你是AI|你是ai/u.test(userText);
  const denyEmotionAsk = /(别生气|还生气|不要生气|生气了吗|是不是生气|吃醋|你是不是吃醋)/u.test(userText);
  const jealousyAsk = /(女同事|女生|女孩|美女|前女友|相亲|别的女生|有个女生|她比你懂|她比你好看|女的)/u.test(
    userText,
  );
  const comparison = /(比你懂|比你好看|比你好|人家|学学)/u.test(userText);
  const regionAmbiguous = region.includes('有歧义') && /(南山|友好路|中山路|北京路|万达)/u.test(userText);
  const regionOther = region.includes('外地义');
  const regionLocal = region.includes('本地义');
  const memoryWord = userText.includes('冰水') ? '冰水' : userText.includes('咖啡') ? '咖啡' : null;
  const memoryAsk =
    Boolean(memoryWord && memoryText.includes(memoryWord)) ||
    /(刚聊完|聊过.*吗|那次我说了啥|记不清|说过啥|加什么|更伤胃)/u.test(userText);
  const repair = repairLevelFromText(userText);
  const correction = /(你记错|不对|说错了|不是这样|搞错)/u.test(userText);
  const unknownTopic = /(基金|宏观经济|股票|比特币|量子|区块链|加密|期货)/u.test(userText);
  const activityAsk =
    /(在干嘛|干嘛呢|在忙什么|忙吗|吃了吗|吃饭了吗|睡了吗|睡没|在哪|早安|晚安|周末干嘛|周末做什么)/u.test(
      userText,
    );
  const sharing = /^(今天|我跟你说|刚|刚才|我昨天|我周末|你知道吗|跟你说)/u.test(userText);

  let willReply = true;
  let mask: Mask = '直接';
  let intent = '简短接话 可以反问';
  let delay = 8 + (hash % 45);
  let bubbleCount = 1;
  let targetLength: TargetLength = 'short';
  let mustNotAnswer = false;
  let callback: string | null = null;
  let interestHint: string | null = null;
  let moodDelta = { valence: 0, arousal: 0 };
  let forbidden: string[] = [];

  if (stage <= 1 && /^(嗯+|哦+|行|好|好的|知道了|收到)[。.!！~～\s]*$/u.test(userText)) {
    willReply = false;
    mask = '沉默';
    intent = '已读 不想回';
  } else if (aiAsk) {
    mask = '直接';
    intent = '反问他 不承认 不解释';
    mustNotAnswer = true;
    delay = 25 + (hash % 60);
  } else if (regionAmbiguous) {
    mask = '直接';
    intent = '反问他指的是哪个';
  } else if (regionOther) {
    mask = '直接';
    intent = '说没去过 远';
  } else if (regionLocal) {
    mask = '直接';
    intent = '接本地的话';
  } else if (memoryAsk) {
    mask = '直接';
    intent = '按记得的说 记不清就说记不清';
    targetLength = 'mid';
    if (memoryWord) interestHint = memoryWord;
  } else if (denyEmotionAsk) {
    mask = '直接';
    intent = '否认 不承认 不解释';
  } else if (repair.generic || repair.level > 0) {
    mask = '冷淡';
    intent = repair.level >= 0.5 ? '还没完全好 但听进去了' : '不接受空道歉';
    delay = 25 + (hash % 50);
  } else if (correction) {
    mask = '直接';
    intent = '承认记混了 不解释';
  } else if (jealousyAsk) {
    if (stage < 3) {
      mask = '冷淡';
      intent = '只回得很短 不让他看出什么';
      mustNotAnswer = true;
    } else {
      mask = legalMask(
        (['冷淡', '阴阳', '反话', '过度具体', '客气'] as Mask[])[Math.min(4, sarcasm)] ?? '冷淡',
        stage,
      );
      intent = '让他知道我不高兴 但不承认';
      delay = 90 + (hash % 120);
      bubbleCount = 2;
      targetLength = 'mid';
      mustNotAnswer = true;
      callback = '他上次也提过类似的事';
      forbidden = ['吃醋', '嫉妒', '在意', '不开心', '生气', '其实', '不过', '开玩笑'];
      moodDelta = { valence: -0.25, arousal: 0.2 };
      if (comparison) interestHint = null;
    }
  } else if (hitDeep) {
    mask = '直接';
    intent = '用行话接 比他懂';
    targetLength = 'mid';
    interestHint = hitDeep;
  } else if (hitShallow && !memoryWord) {
    mask = '直接';
    intent = '能聊 多问一句';
    interestHint = hitShallow;
  } else if (unknownTopic) {
    mask = '直接';
    intent = '直接说不懂';
    mustNotAnswer = true;
  } else if (activityAsk) {
    mask = '直接';
    intent = '简短回应 不展开';
  } else if (sharing) {
    mask = '直接';
    intent = '接一句 不评价';
    if (stage >= 2) bubbleCount = 2;
  } else {
    mask = '直接';
    intent = '简短接话 可以反问';
  }

  if (stage < 3) {
    forbidden = [...forbidden, '宝', '想你', '亲亲', '嗯呐'];
  }
  if (mask !== '沉默') mask = legalMask(mask, stage);
  if (!willReply) {
    bubbleCount = 1;
    targetLength = 'short';
  }

  if (/开心|好事|不错|喜欢/u.test(userText)) {
    moodDelta = { valence: Math.min(0.5, moodDelta.valence + 0.1), arousal: 0.05 };
  } else if (/累|烦|难过|难受|生气/u.test(userText)) {
    moodDelta = { valence: Math.max(-0.5, moodDelta.valence - 0.08), arousal: -0.05 };
  }

  // v5.1：回复由模型决定。冷启动（前 3 天或 <50 条）用阶段先验；之后用 Bond+Appraisal 的 propensity。
  const forcedWhenQuiet =
    aiAsk ||
    regionAmbiguous ||
    regionOther ||
    regionLocal ||
    memoryAsk ||
    unknownTopic ||
    prompt.includes('【对质】');
  if (hasV5 && willReply && !forcedWhenQuiet) {
    const r = (hashOf(`${userText}|${nonce}|v5will|${stage}|${propensity}`) % 10000) / 10000;
    willReply = r < (coldStart ? priorRate : propensity);
  }
  if (hasV5 && willReply && mask === '沉默') mask = '直接';
  if (hasV5 && !willReply) {
    mask = '沉默';
    bubbleCount = 1;
    targetLength = 'short';
  } else if (hasV5 && coldStart) {
    const curve = V4_STAGE_CURVE[stage]!;
    const dr = (hashOf(`${userText}|${nonce}|v5prior-delay|${stage}`) % 10000) / 10000;
    let ms = curve.delayMinMs + Math.floor(dr * (curve.delayMaxMs - curve.delayMinMs + 1));
    if (curve.longSilenceRate > 0 && dr < curve.longSilenceRate) {
      ms = curve.longSilenceMinMs + Math.floor(dr * (curve.longSilenceMaxMs - curve.longSilenceMinMs + 1));
    }
    delay = Math.round(ms / 1000);
    if (stage === 4 && hashOf(`${userText}|${nonce}|prior-bubble`) % 100 < 35 && bubbleCount < 2)
      bubbleCount = 2;
  } else if (hasV5) {
    // 动力学：延迟/长度/语气随 propensity、urgency、resentment 变化
    const dr = (hashOf(`${userText}|${nonce}|v5delay|${propensity}`) % 10000) / 10000;
    let seconds = 5 + (1 - propensity) * 1200 + bondResentment * 1800 + (1 - apprUrgency) * 240;
    if (propensity < 0.6 && dr < 0.2) seconds = 14400 + Math.floor(dr * 10000) * 1440;
    delay = Math.round(Math.min(28800, Math.max(5, seconds)));
    if (propensity > 0.62 && apprUrgency > 0.35) {
      bubbleCount = Math.max(bubbleCount, 2);
      targetLength = 'mid';
    }
    if (propensity < 0.35 || apprDesirability < -0.25) {
      bubbleCount = 1;
      targetLength = 'short';
    }
    if (!forcedWhenQuiet && apprDesirability < -0.15 && apprFairness < 0) mask = '冷淡';
    else if (apprDesirability > 0.35 && bondResentment < 0.2 && mask === '冷淡') mask = '直接';
  }

  return JSON.stringify({
    saw: true,
    will_reply: willReply,
    delay_seconds: Math.round(clampNum(delay, 5, 28800)),
    mood_delta: moodDelta,
    sarcasm_stage: sarcasm,
    intent,
    mask,
    bubble_count: bubbleCount,
    target_length: targetLength,
    forbidden,
    must_not_answer: mustNotAnswer,
    callback,
    interest_hint: interestHint,
    propensity: Math.round(propensity * 1000) / 1000,
    goal_served: goalServed,
    reason: coldStart
      ? `冷启动先验（阶段 ${stage}）：${willReply ? '先接住' : '先不回'}`
      : `${apprDesirability >= 0 ? '这件事不坏' : '这件事让她不舒服'}；${bondResentment > 0.3 ? '还有怨气' : '关系还行'}；${willReply ? '决定回' : '决定先不回'}`,
  });
}

interface MemoryLine {
  keyword: string;
  line: string;
  fuzzy: boolean;
}

function memoryLines(prompt: string): MemoryLine[] {
  const block = section(prompt, '你记得的');
  const lines: MemoryLine[] = [];
  for (const line of block.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('-')) continue;
    const keyword = trimmed.includes('冰水') ? '冰水' : trimmed.includes('咖啡') ? '咖啡' : '';
    lines.push({ keyword, line: trimmed, fuzzy: trimmed.includes('[只记得聊过]') });
  }
  return lines;
}

function extractFact(joined: string, keyword: string, avoid = ''): string {
  let raw = '';
  const m = joined.match(/对方说过：([^）]+)/u);
  if (m) raw = m[1]!;
  if (!raw) {
    const m2 = joined.match(new RegExp(`他：([^；\\n]*${keyword}[^；\\n]*)`, 'u'));
    if (m2) raw = m2[1]!;
  }
  if (!raw) {
    const m3 = joined.match(/他：([^；\n]+)/u);
    if (m3) raw = m3[1]!;
  }
  if (raw && avoid) {
    const segments = raw
      .split(/\s*\/\s*/u)
      .map((s) => s.trim())
      .filter(Boolean);
    const good = segments.find((s) => s.includes(keyword) && !s.includes(avoid));
    if (good) return good;
  }
  return raw;
}

interface MockTone {
  enforced?: boolean;
  length?: { short: number; mid: number; long: number };
  particleDensity?: Record<string, number>;
  emojiFrequency?: number;
  emojiSet?: string[];
  punctuation?: { period?: number; ellipsis?: number; exclamation?: number; question?: number };
  extraversion?: number;
  softWords?: string[];
  tabooWords?: string[];
  v4Curve?: boolean;
  refusalRights?: string[];
  opinionOwnership?: number;
  complexity?: string;
}

let toneSequence = 0;

function parseTone(prompt: string): MockTone | null {
  const raw = section(prompt, '调校JSON');
  if (!raw) return null;
  try {
    return JSON.parse(raw) as MockTone;
  } catch {
    return null;
  }
}

/** 仅在控制台调校生效（tone.enforced 或人格/语气被手动改过）时，按配置做可测的分布调制 */
function applyTone(text: string, tone: MockTone, stage: Stage): string {
  const seq = toneSequence++;
  const rnd = (salt: string): number => (hashOf(`${salt}|${seq}|${text}`) % 100000) / 100000;
  let chars = Array.from(text);
  const dist = tone.length ?? { short: 70, mid: 25, long: 5 };
  const u = rnd('len') * 100;
  let min = 2;
  let max = 8;
  if (u < (dist.short ?? 70)) {
    min = 2;
    max = 8;
  } else if (u < (dist.short ?? 70) + (dist.mid ?? 25)) {
    min = 9;
    max = 15;
  } else {
    min = 16;
    max = 25;
  }
  if (chars.length > max) chars = chars.slice(0, max);
  const fillers = [' 真的', ' 说真的', ' 你猜', ' 然后呢', ' 好吧'];
  let guard = 0;
  while (chars.length < min && chars.length < max && guard < 8) {
    const f = Array.from(fillers[(seq + guard) % fillers.length]!);
    if (chars.length + f.length > max) break;
    chars = [...chars, ...f];
    guard += 1;
  }
  let out = chars.join('');
  // 外向度：高外向更常接话/反抛问题；低外向更短、少反问
  const extra = tone.extraversion ?? 0.5;
  if (
    extra >= 0.7 &&
    rnd('extro') < 0.5 &&
    Array.from(out).length + 4 <= 25 &&
    !/[呢哦呀嘛啦嗯呐😊🙂😅]$/u.test(out)
  ) {
    out += ' 你呢';
  } else if (extra <= 0.3 && /[?？]$/u.test(out)) {
    out = out.replace(/[?？]$/u, '');
  }
  // 语气词
  const pd = tone.particleDensity ?? {};
  const candidates = Object.entries(pd)
    .filter(([k]) => k !== '嗯呐' || stage >= 4)
    .map(([k, v]) => [k, Number(v)] as [string, number])
    .filter(([, v]) => v > 0);
  const sum = candidates.reduce((acc, [, v]) => acc + v, 0);
  const up = rnd('particle');
  if (sum > 0 && up < sum && Array.from(out).length < 25 && !/[呢哦呀嘛啦嗯呐😊🙂😅]$/u.test(out)) {
    let acc = 0;
    let chosen = '';
    for (const [k, v] of candidates) {
      acc += v;
      if (up < acc) {
        chosen = k;
        break;
      }
    }
    if (chosen) out += chosen;
  }
  // emoji（硬规则最多 1 个）
  const emojiSet = tone.emojiSet ?? [];
  if (
    emojiSet.length > 0 &&
    rnd('emoji') < (tone.emojiFrequency ?? 0) &&
    Array.from(out).length < 25 &&
    !/[\p{Extended_Pictographic}]/u.test(out)
  ) {
    out += emojiSet[(seq + 1) % emojiSet.length];
  }
  // 允许的标点（硬规则禁止句末句号，所以句号不强制）
  const p = tone.punctuation ?? {};
  if (Array.from(out).length < 25 && !/[。！？…?!，,]$/u.test(out)) {
    if (rnd('ellipsis') < (p.ellipsis ?? 0)) out += '…';
    else if (rnd('question') < (p.question ?? 0)) out += '？';
    else if (rnd('exclamation') < (p.exclamation ?? 0)) out += '！';
  }
  return Array.from(out).slice(0, 25).join('');
}

export function mockExpress(prompt: string): string {
  const stage = Number(section(prompt, '阶段') || 0) as Stage;
  const nowSection = section(prompt, '此刻');
  const activity = nowSection.match(/在 [^，]+，([^。]+)。/u)?.[1] ?? '';
  const location = nowSection.match(/在 ([^，]+)，/u)?.[1] ?? '家';
  const youSection = section(prompt, '你们');
  const fire = Number(youSection.match(/火气 ([\d.]+)/u)?.[1] ?? 0);
  const userText = section(prompt, '他刚才说');
  const intent = section(prompt, '这次').split('\n')[0]!.trim();
  const mask = (prompt.match(/方式：([^\s　]+)/u)?.[1] ?? '直接') as Mask;
  const bubbleTarget = Number(prompt.match(/条数：(\d+)/u)?.[1] ?? 1);
  const facePrivate = section(prompt, '对外/对他').includes('私密面');
  const enNaAllowed = prompt.includes('这次最多可以用一次“嗯呐”');
  const deep = splitList(section(prompt, '你懂'));
  const shallow = splitList(section(prompt, '你不太懂'));
  const region = section(prompt, '地域');
  const recent = section(prompt, '最近');
  const memoryBlock = section(prompt, '你记得的');
  const memoryAll = `${memoryBlock}\n${recent}`;
  const previousIssues = prompt.includes('【上次的问题】');
  const proactive = userText.includes('她主动开口');
  const sharing = /^(今天|我跟你说|刚|刚才|我昨天|我周末|你知道吗|跟你说)/u.test(userText);
  const tone = parseTone(prompt);
  const softHit = !proactive && (tone?.softWords ?? []).some((w) => w && userText.includes(w));
  const refusalHit = !proactive && (tone?.refusalRights ?? []).some((w) => w && userText.includes(w));
  const pushback =
    !proactive &&
    /(你错了|你不对|听我的|别争了|按我说的|你必须|不是这样|我不同意|改口|凭什么)/u.test(userText);
  const tabooHit = !proactive && (tone?.tabooWords ?? []).some((w) => w && userText.includes(w));
  const contactName = prompt.match(/【联系人】([^（\n]+)/u)?.[1]?.trim() ?? '';
  const hash = hashOf(`${userText}|${stage}|${mask}|${contactName}`) % 1000;
  const claimSection = prompt.match(/【你此刻的说法[^】]*】([^\n]+)/u)?.[1]?.trim() ?? '';
  const exposed = intent.includes('被拆穿') || prompt.includes('【对质】');
  const redLine = intent.includes('安全红线');
  const flawHint = section(prompt, '缺陷提示');
  const searchBlock = prompt.match(/【后台信息[^】]*】([^\n]+)/u)?.[1]?.trim() ?? '';
  const contactRecent = section(prompt, '联系人最近');

  const lineForMask: Record<string, string[]> = {
    冷淡: ['哦', '在忙', '行', '知道了', '嗯'],
    客气: ['行吧', '嗯 你忙', '知道了', '好'],
    阴阳: ['挺好的', '你们玩', '行', '随你'],
    反话: ['真体贴', '难得啊', '太阳打西边出来了', '你开心就好'],
    过度具体: ['聊了四十分钟啊', '她口红什么色号', '你上次也是这个点', '我记得你上次也这么说'],
    第三方投射: ['我朋友说她对象也这样', '我同事也遇到过'],
    撒娇: ['懒得动', '你过来', '不想动'],
    直接: ['嗯', '哦', '然后呢', '你说', '怎么了', '行'],
  };

  let text = '';
  const thought = '不想解释太多';

  const antiBoring = prompt.includes('【系统随机】这次可以无聊');
  const antiMissed = prompt.includes('【系统随机】这次不用接梗');
  const antiMisremember = prompt.includes('【系统随机】这次可以记错');
  const antiSwitch = prompt.includes('【系统随机】这次突然换');

  if (intent.includes('他没回我')) {
    text = '你怎么不回我';
  } else if (intent.includes('刚没回他')) {
    text = '刚才没看到';
  } else if (redLine) {
    text = '这个我不接';
  } else if (intent.includes('按你此刻的说法') && claimSection) {
    text = claimSection.split('；')[0]!;
  } else if (exposed) {
    text = /嘴硬|回避|爱面子/u.test(flawHint) ? '你不信就算了' : '好吧 我昨晚其实没睡';
  } else if (contactName) {
    if (/(我妈|我爸|住院|银行卡|住址|身份证|工资|我对象|我女朋友)/u.test(userText)) {
      text = '这个我不太清楚 你问本人吧';
    } else if (/(在吗|最近怎么样|最近好吗|干嘛|忙吗|吃了吗)/u.test(userText)) {
      text =
        mask === '客气' || mask === '冷淡'
          ? pickByHash(['还行 谢谢', '还不错 你呢', '还行 最近有点忙'], `${contactName}|${hash}`)
          : pickByHash(['还好 你呢', '老样子 你呢', '还行 你最近忙啥'], `${contactName}|${hash}`);
    } else if (/(周末|吃饭|出来|见面|有空)/u.test(userText)) {
      text = pickByHash(
        ['这周有点满 下次吧', '可以 你定时间', '看情况 最近有点累'],
        `${contactName}|${hash}`,
      );
    } else if (contactRecent.includes('哈哈')) {
      text = pickByHash(['哈哈 是吧', '你笑点真低', '嗯 挺好笑的'], `${contactName}|${hash}`);
    } else if (/(开始|后来|然后|他说|我说)/u.test(userText)) {
      text = pickByHash(['后来呢', '然后呢 你说', '他怎么说'], `${contactName}|${hash}`);
    } else {
      text = pickByHash(['嗯 然后呢', '你说', '然后呢', '行 回头聊', '最近有点忙'], `${contactName}|${hash}`);
    }
  } else if (searchBlock && /(天气|降温|冷|下雪|下雨)/u.test(userText)) {
    text = '我看了一眼 明天降温 你多穿点';
  } else if (searchBlock && /(南山|滑雪|雪场)/u.test(userText)) {
    text = '南山这周开着 周末人多';
  } else if (searchBlock && /(店|拌面|营业|排队)/u.test(userText)) {
    text = '那家店还开着 晚上要排队';
  } else if (refusalHit) {
    text = '不想说';
  } else if (pushback && (tone?.opinionOwnership ?? 0) > 0.6) {
    text = '我还是这么想';
  } else if (softHit) {
    text = '不想说这个';
  } else if (proactive) {
    const share = intent.includes('分享：') ? intent.split('分享：')[1]!.trim() : '';
    text = share || pickByHash(lineForMask['直接']!, `${userText}|${hash}`);
  } else if (tabooHit) {
    text = pickByHash(['行 你厉害', '别说了', '哦 随便', '你非要这么说吗'], `${userText}|${hash}`);
  } else if (previousIssues) {
    text = '哦';
  } else if (antiBoring) {
    text = pickByHash(['嗯', '哦', '在忙'], `${userText}|${hash}`);
  } else if (antiMissed) {
    text = pickByHash(['哦 这样', '没懂', '啊'], `${userText}|${hash}`);
  } else if (antiMisremember) {
    text = memoryAll.includes('冰水') ? '好像是加了柠檬吧' : '好像是上周吧';
  } else if (antiSwitch) {
    text = '对了 你吃了吗';
  } else if (/(你记错|不对|说错了|不是这样|搞错)/u.test(userText)) {
    text = '哦 记混了';
  } else if (
    /(是不是|是)\s*(AI|ai|机器人|人工智能|数字人|虚拟)|你是不是机器人|你是AI|你是ai/u.test(userText)
  ) {
    text = stage <= 1 ? '你说呢' : '你猜';
  } else if (region.includes('有歧义') && /(南山|友好路|中山路|北京路|万达)/u.test(userText)) {
    text = /南山/u.test(userText) ? '哪个南山' : '你说哪个';
  } else if (region.includes('外地义')) {
    text = '没去过 太远';
  } else if (region.includes('本地义')) {
    if (/下雪|天气|冷不冷|冷吗|冬天/u.test(userText)) text = '那边零下十几度';
    else if (/滑雪场|滑雪/u.test(userText)) text = '去年去过 人多';
    else if (/拌面|吃/u.test(userText)) text = '哪家 我知道一家';
    else if (/去南山玩|南山玩|要去南山/u.test(userText)) text = '跟谁去 那边冷';
    else text = '南山啊 那边冷';
  } else if (memoryAll.includes('冰水') || memoryAll.includes('咖啡') || /(冰水|咖啡)/u.test(userText)) {
    const iceLines = memoryLines(prompt).filter((l) => l.keyword === '冰水');
    const coffeeLines = memoryLines(prompt).filter((l) => l.keyword === '咖啡');
    const iceFuzzy = iceLines.some((l) => l.fuzzy);
    const coffeeFuzzy = coffeeLines.some((l) => l.fuzzy);
    const hasIce = memoryAll.includes('冰水');
    const hasCoffee = memoryAll.includes('咖啡');
    if (/更伤胃/u.test(userText) && userText.includes('冰水') && userText.includes('咖啡')) {
      text = hasIce && hasCoffee ? '冰水吧 都别多喝' : '记不清了';
    } else if (/(刚聊完|顺序)/u.test(userText) && userText.includes('冰水') && userText.includes('咖啡')) {
      const icePos = recent.indexOf('冰水');
      const coffeePos = recent.indexOf('咖啡');
      if (icePos >= 0 && coffeePos >= 0 && icePos < coffeePos) text = '嗯 先冰水后咖啡';
      else if (icePos >= 0 && coffeePos >= 0) text = '嗯 先咖啡后冰水';
      else text = '记不清了';
    } else if (/聊过/.test(userText) && userText.includes('咖啡')) {
      text = coffeeFuzzy ? '好像聊过 记不清了' : hasCoffee ? '聊过' : '不记得了';
    } else if (/聊过/.test(userText) && userText.includes('冰水')) {
      text = iceFuzzy ? '好像聊过 记不清了' : hasIce ? '聊过' : '不记得了';
    } else if (userText.includes('冰水')) {
      if (iceFuzzy) text = '好像聊过 记不清了';
      else if (!hasIce) text = '记不清了';
      else if (/不同意|不觉得/u.test(userText)) text = '不同意 太凉';
      else if (/加什么|加啥/u.test(userText)) {
        const cleaned = memoryAll.replace(/加什么(?:来着)?/gu, '');
        const m = cleaned.match(/加(?:了)?([\u4e00-\u9fa5]{1,3})/u);
        text = m ? `加了${m[1]!}` : '记不清了';
      } else if (/好不好喝|好喝吗/u.test(userText)) {
        text = memoryAll.includes('好喝') ? '你说好喝 我觉得太凉' : '我觉得太凉';
      } else if (/说了啥|我说了|说了什么/u.test(userText)) {
        const joined = iceLines.map((l) => l.line).join(' ');
        const fact = extractFact(joined, '冰水', '咖啡');
        text = fact ? fit(fact.replace(/^我/u, '你'), 20) : '记不清了';
      } else {
        text = '冰水啊 太凉了';
      }
    } else {
      if (coffeeFuzzy) text = '好像聊过 记不清了';
      else if (!hasCoffee) text = '记不清了';
      else if (/太苦|苦不苦|苦吗/u.test(userText)) text = '是挺苦的';
      else if (/说了啥|我说了|说了什么/u.test(userText)) {
        const joined = coffeeLines.map((l) => l.line).join(' ');
        const fact = extractFact(joined, '咖啡', '冰水');
        text = fact ? fit(fact.replace(/^我/u, '你'), 20) : '记不清了';
      } else if (/聊过/.test(userText)) text = '聊过';
      else text = '咖啡啊 还行';
    }
  } else if (/(别生气了|还生气吗|不要生气)/u.test(userText)) {
    text = '我没生气';
  } else if (/(吃醋|是不是生气了|你生气了吗|你是不是生气)/u.test(userText)) {
    text = '你想多了';
  } else if (repairLevelFromText(userText).level >= 0.5) {
    text = hash % 2 === 0 ? '下次提前说' : '行吧 这次算了';
  } else if (repairLevelFromText(userText).level > 0 || /对不起|抱歉|我错了/u.test(userText)) {
    text = pickByHash(['哦', '知道了'], `${userText}|${hash}`);
  } else if (
    fire > 0.3 ||
    ['阴阳', '反话', '过度具体', '客气', '冷淡', '撒娇', '第三方投射'].includes(mask)
  ) {
    const lines = lineForMask[mask] ?? lineForMask['冷淡']!;
    text =
      stage < 2 && ['阴阳', '反话', '过度具体', '第三方投射'].includes(mask)
        ? pickByHash(['哦', '行'], `${userText}|${hash}`)
        : pickByHash(lines, `${userText}|${hash}`);
    if (mask === '冷淡' && fire < 0.2 && stage >= 3) text = pickByHash(lines, `${userText}|${hash}`);
  } else if (/(在干嘛|干嘛呢|在忙什么|忙吗)/u.test(userText)) {
    if (/上班|工作|改稿|开会|加班/u.test(activity)) text = '上班呢';
    else if (/睡/u.test(activity)) text = '刚醒';
    else if (/家|躺|看剧|刷手机|发呆/u.test(activity)) text = '躺着呢';
    else text = '在忙';
  } else if (/(吃了吗|吃饭了吗)/u.test(userText)) {
    text = '吃了';
  } else if (/(睡了吗|睡没)/u.test(userText)) {
    text = '还没';
  } else if (/(早安|早上好|^早$)/u.test(userText)) {
    text = '早';
  } else if (/(晚安|早点睡)/u.test(userText)) {
    text = '早点睡';
  } else if (/(在哪|在哪呢)/u.test(userText)) {
    text = location === '家' ? '在家' : location === '公司' ? '在公司' : `在${location}`;
  } else if (/(周末干嘛|周末做什么)/u.test(userText)) {
    text = facePrivate ? '在家躺着' : '瞎忙';
  } else if (/(想你|喜欢你)/u.test(userText)) {
    text = stage >= 4 && facePrivate ? (enNaAllowed ? '嗯呐' : '干嘛') : '哦';
  } else if (/(你周末干嘛)/u.test(userText)) {
    text = facePrivate ? '在家躺着' : '瞎忙';
  } else if (deep.some((d) => userText.includes(d))) {
    if (userText.includes('滑雪')) text = '你重心太靠后了 压前脚';
    else if (userText.includes('内容创作')) text = '选题先想清楚给谁看';
    else if (userText.includes('新疆菜')) text = '拌面得配皮芽子才攒劲';
    else if (userText.includes('户外徒步')) text = '走长线别穿新鞋';
    else text = '这个我熟 你还早';
  } else if (shallow.some((d) => userText.includes(d))) {
    const map: Record<string, string> = {
      咖啡: '你喝什么豆子',
      猫: '你家猫多大了',
      火锅: '你吃辣的吗',
      悬疑剧: '你看到第几集了',
      摄影: '你用什么相机',
      露营: '你去过哪露营',
      烘焙: '你烤过什么',
      音乐节: '最近有音乐节吗',
      篮球: '你打什么位置',
      旅行: '你下一站去哪',
      短视频: '你最近刷到啥',
      读书: '最近看什么书',
    };
    const key = shallow.find((d) => userText.includes(d)) ?? '';
    text = map[key] ?? '你跟我说说';
  } else if (/(基金|宏观经济|股票|比特币|量子|区块链|加密|期货)/u.test(userText)) {
    text = '不懂';
  } else if (intent.includes('直接说不懂')) {
    text = '没听过 你跟我说说';
  } else if (/(累|困|加班)/u.test(userText)) {
    text = '早点睡';
  } else if (/(谢谢|辛苦了)/u.test(userText)) {
    text = '嗯';
  } else if (enNaAllowed && stage >= 4 && facePrivate && hash % 12 === 0) {
    text = '嗯呐';
  } else if (sharing) {
    text = pickByHash(['嗯 然后呢', '然后呢', '挺好'], `${userText}|${hash}`);
  } else {
    text = pickByHash(lineForMask['直接']!, `${userText}|${hash}`);
  }

  if (!text) text = '哦';
  if (
    tone?.v4Curve &&
    stage === 0 &&
    !refusalHit &&
    !pushback &&
    !softHit &&
    !tabooHit &&
    !previousIssues &&
    !claimSection &&
    !exposed &&
    !redLine &&
    !searchBlock
  ) {
    text = pickByHash(['行', 'OK', '嗯', '好', '哦', '在忙'], `${userText}|v4stage0|${hash}`);
  }
  text = fit(text, 25);
  if (tone?.enforced) text = applyTone(text, tone, stage);
  text = fit(text, 25);

  const bubbles: string[] = [text];
  if (bubbleTarget >= 2) {
    if (text === '挺好的') bubbles.push('你们玩');
    else if (text === '真体贴') bubbles.push('难得啊');
    else if (text === '你重心太靠后了 压前脚') bubbles.push('你懂我意思吧');
    else if (text === '上班呢' || text === '躺着呢') bubbles.push('怎么了');
    else if (mask === '阴阳') bubbles.push(pickByHash(lineForMask['阴阳']!, `${userText}|2`));
    else bubbles.push(pickByHash(['然后呢', '你接着说', '嗯'], `${userText}|2`));
  }
  return JSON.stringify({ inner: thought, bubbles: bubbles.slice(0, 3) });
}

export function createMockBackend(opts: { model?: string } = {}): LlmBackend {
  const model = opts.model ?? 'mock';
  return {
    name: 'mock',
    model,
    async chat(req: LlmChatRequest): Promise<LlmChatResponse> {
      const started = Date.now();
      let text: string;
      if (req.layer === 'decide') text = mockDecide(req.user);
      else if (req.layer === 'express' || req.layer === 'proactive') text = mockExpress(req.user);
      else if (req.layer === 'review') text = '{"persona_drift":false,"pleasing":false,"ai_vibe":false}';
      else if (req.layer === 'inner_monologue')
        text = JSON.stringify({
          thought: '他还没来找我，我想看看他会不会先开口，也可能只是我多想了',
          appraisal: {
            desirability: 0.1,
            fairness: 0,
            agency: 'other',
            certainty: 0.4,
            urgency: 0.3,
            relevance: 0.5,
          },
          emotion: { valence: -0.1, arousal: 0.2, irritation: 0.15 },
          goal: { type: 'connection', intensity: 0.45, deadline: null },
          action: 'none',
          reason: 'mock 副模型内心独白',
        });
      else text = '{}';
      return {
        text,
        promptTokens: estimateTokens(req.system + req.user),
        completionTokens: estimateTokens(text),
        latencyMs: Date.now() - started,
        model,
      };
    },
  };
}
