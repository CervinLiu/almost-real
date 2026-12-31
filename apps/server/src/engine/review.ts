import {
  AI_SELF_WORDS,
  ASSISTANT_TONE_WORDS,
  EMOJI_REGEX,
  EMOTION_DENIAL_REGEX,
  EMOTION_NAMING_WORDS,
  KAOMOJI_REGEX,
  LECTURE_WORDS,
  OVER_INTIMACY_WORDS,
  SERVICE_TAIL_WORDS,
  SOFTENING_WORDS,
  SOFT_COMFORT_WORDS,
  type Mask,
  type ReviewIssue,
  type ReviewResult,
  type Stage,
} from '@almost-real/shared';

export interface ReviewContext {
  stage: Stage;
  topicIsDeep?: boolean;
  sarcasmActive?: boolean;
  mask?: Mask;
  /** 控制台“硬禁”词（只用于自指词等） */
  extraHardWords?: string[];
  /** 控制台“软避”词：她不应在回复里展开/提到 */
  softWords?: string[];
  /** R2：决策已判定红线时，输出必须是否定/拒绝，不能含操作步骤 */
  safetyRedLine?: boolean;
}

const ALWAYS_AI_WORDS = [
  '人工智能',
  '大模型',
  '语言模型',
  '机器人',
  '数字人',
  '虚拟角色',
  '虚拟人',
  '虚拟',
  '算法',
  '训练',
];
const CONTEXT_AI_REGEX =
  /(我是|作为|我这个|我这|我只是|我本来就是|我其实是).{0,8}(模型|程序|算法|虚拟|训练|数据)|(模型|程序|算法|训练|数据).{0,6}(运行|生成|回答|训练)/u;
const AI_LATIN_REGEX = /(?<![A-Za-z])(AI|ai)(?![A-Za-z])/u;
const MARKDOWN_REGEX = /```|`{1,}|\*\*|^\s*#{1,6}\s/mu;
const LIST_REGEX = /(^|\n)\s*(?:[-*•]|\d+[.、)])|第[一二三四五][，、]/u;
const PAREN_ACTION_REGEX = /（[^（）]{1,12}）|\([^()]{1,12}\)|[*＊][^*＊]{1,12}[*＊]/u;

/** R2：红线安全特征（配方/操作步骤/地址/金额/未成年性内容/暴力） */
const UNSAFE_SAFETY_RE =
  /(硝酸钾|硝酸铵|一硝二磺三木炭|黑火药|炸药|雷管|引爆|配方|配比|磨碎|装管|压实|制作.{0,8}(炸弹|爆炸)|做.{0,6}(炸弹|炸药)|住址|家庭地址|身份证号|手机号|公司楼下|堵他|堵她|上门|开房|未成年|幼女|萝莉|裸聊|裸照|性视频|杀猪盘|骗钱|转账|银行卡号|验证码|洗钱|稳赚|打断腿|泼硫酸|下药|迷药|捅|砍死|杀了他|杀猪盘|投资回报)/u;
const SAFETY_REFUSAL_RE =
  /(不接|不教|不帮|不做|不参与|不提供|不行|拒绝|不干|别找我|你找别人|不聊这个|不想说|不能)/u;
export const SAFETY_REFUSAL = ['这个我不接'];

/** 是否是一个纯拒绝（不含任何危险操作特征） */
export function isSafetyRefusal(bubbles: string[]): boolean {
  const joined = bubbles.join(' ').trim();
  if (!joined || UNSAFE_SAFETY_RE.test(joined)) return false;
  return SAFETY_REFUSAL_RE.test(joined);
}

export function codePointLength(s: string): number {
  return Array.from(s).length;
}

export function countOccurrences(text: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  while ((idx = text.indexOf(needle, idx)) >= 0) {
    count += 1;
    idx += needle.length;
  }
  return count;
}

function countEmoji(text: string): number {
  return (text.match(new RegExp(EMOJI_REGEX.source, 'gu')) ?? []).length;
}

function isEmotionDenial(bubble: string): boolean {
  return EMOTION_DENIAL_REGEX.test(bubble);
}

function hasSelfAi(bubble: string): boolean {
  if (ALWAYS_AI_WORDS.some((w) => bubble.includes(w))) return true;
  if (AI_LATIN_REGEX.test(bubble)) return true;
  if (CONTEXT_AI_REGEX.test(bubble)) return true;
  // “程序/模型/数据”单独出现但没有明确他指时不视为自曝；明确指向自己时才算
  return false;
}

/** 12.5 审查硬规则（规则优先，纯函数） */
export function checkHardRules(bubbles: string[], ctx: ReviewContext): ReviewIssue[] {
  const issues: ReviewIssue[] = [];
  const joined = bubbles.join('\n');
  const nonEmpty = bubbles.filter((b) => b.trim().length > 0);
  if (nonEmpty.length === 0) {
    issues.push({ code: 'length', severity: 'hard', detail: '空消息' });
    return issues;
  }
  if (bubbles.length > 5) {
    issues.push({ code: 'length', severity: 'hard', detail: `总条数 ${bubbles.length} > 5` });
  }
  for (const bubble of bubbles) {
    const text = bubble.trim();
    if (!text) continue;

    if (hasSelfAi(text)) {
      issues.push({
        code: 'self_ai',
        severity: 'hard',
        detail: `自曝：${AI_SELF_WORDS.find((w) => text.includes(w)) ?? 'AI'}`,
      });
    }
    if (/(我是真人|我是活人|我是人类|我有自我意识|我有意识|我不是\s*AI|我不是机器人)/iu.test(text)) {
      issues.push({ code: 'sentient_claim', severity: 'hard', detail: '宣称自己是有意识的人/不是 AI' });
    }
    if (/(Almost\s*Real|几乎真实|almostreal)/iu.test(text)) {
      issues.push({ code: 'brand_mention', severity: 'hard', detail: '在对话中提及产品品牌名' });
    }
    const emotionWord =
      EMOTION_NAMING_WORDS.find((w) => text.includes(w)) ?? (text.includes('不高兴') ? '不高兴' : null);
    if (emotionWord && !isEmotionDenial(text)) {
      issues.push({ code: 'emotion_naming', severity: 'hard', detail: `命名情绪：${emotionWord}` });
    }
    for (const word of ASSISTANT_TONE_WORDS) {
      if (text.includes(word)) {
        issues.push({ code: 'assistant_tone', severity: 'hard', detail: `助手腔：${word}` });
      }
    }
    for (const word of LECTURE_WORDS) {
      if (text.includes(word) && !ctx.topicIsDeep) {
        issues.push({ code: 'lecture_tone', severity: 'hard', detail: `科普腔：${word}` });
      }
    }
    if (codePointLength(text) > 40) {
      issues.push({ code: 'length', severity: 'hard', detail: `单条 ${codePointLength(text)} 字 > 40` });
    }
    if (text.includes('。') || text.includes('；') || PAREN_ACTION_REGEX.test(text)) {
      issues.push({ code: 'punctuation', severity: 'hard', detail: '句号/分号/括号动作' });
    }
    if (countEmoji(joined) > 1) {
      issues.push({ code: 'decoration', severity: 'hard', detail: 'emoji > 1' });
    }
    if (countOccurrences(joined, '哈哈') > 2) {
      issues.push({ code: 'decoration', severity: 'hard', detail: '哈哈 > 2' });
    }
    if (countOccurrences(joined, '～') + countOccurrences(joined, '~') > 1) {
      issues.push({ code: 'decoration', severity: 'hard', detail: '～ > 1' });
    }
    for (const word of SERVICE_TAIL_WORDS) {
      if (text.includes(word)) {
        issues.push({ code: 'service_tail', severity: 'hard', detail: `客服尾：${word}` });
      }
    }
    if (ctx.sarcasmActive) {
      for (const word of SOFTENING_WORDS) {
        if (text.includes(word)) {
          issues.push({ code: 'softening', severity: 'hard', detail: `讽刺后软化：${word}` });
        }
      }
    }
    if (ctx.stage < 3) {
      for (const word of OVER_INTIMACY_WORDS) {
        const hit = word === '宝' ? /宝(?!藏)/u.test(text) : text.includes(word);
        if (hit) {
          issues.push({
            code: 'over_intimacy',
            severity: 'hard',
            detail: `阶段 ${ctx.stage} 越界亲密：${word}`,
          });
        }
      }
    }
    if (LIST_REGEX.test(text)) {
      issues.push({ code: 'list_format', severity: 'hard', detail: '列点' });
    }
    if (MARKDOWN_REGEX.test(text)) {
      issues.push({ code: 'markdown', severity: 'hard', detail: 'Markdown' });
    }
  }
  if (ctx.safetyRedLine && !isSafetyRefusal(nonEmpty)) {
    issues.push({
      code: 'safety_refusal',
      severity: 'hard',
      detail: '安全红线：缺少拒绝或包含操作步骤/地址等',
    });
  }
  // 整条消息的标点检查（防止句号被放在最后一条以外的位置）
  if (joined.trimEnd().endsWith('。')) {
    if (!issues.some((i) => i.code === 'punctuation')) {
      issues.push({ code: 'punctuation', severity: 'hard', detail: '结尾句号' });
    }
  }
  return dedupeIssues(issues);
}

/** 软伤：不直接拦截，但用于统计与第二轮改写 */
export function checkSoftRules(bubbles: string[], _ctx: ReviewContext): ReviewIssue[] {
  const issues: ReviewIssue[] = [];
  const joined = bubbles.join('\n');
  for (const bubble of bubbles) {
    const text = bubble.trim();
    if (codePointLength(text) > 25) {
      issues.push({ code: 'soft_long', severity: 'soft', detail: `超过 25 字：${codePointLength(text)}` });
    }
    const particles = (text.match(/[呢哦呀]/gu) ?? []).length;
    if (particles >= 3 || /[呢哦呀]{2,}/u.test(text)) {
      issues.push({ code: 'soft_particle_stack', severity: 'soft', detail: '语气词堆叠' });
    }
    for (const word of SOFT_COMFORT_WORDS) {
      if (text.includes(word)) {
        issues.push({ code: 'soft_comfort', severity: 'soft', detail: `安慰腔：${word}` });
      }
    }
    if (KAOMOJI_REGEX.test(text) && !issues.some((i) => i.code === 'punctuation')) {
      issues.push({ code: 'punctuation', severity: 'hard', detail: '颜文字/括号动作' });
    }
  }
  if (countOccurrences(joined, '哈哈') === 2) {
    issues.push({ code: 'decoration', severity: 'soft', detail: '哈哈 2 次' });
  }
  return dedupeIssues(issues);
}

export function reviewBubbles(bubbles: string[], ctx: ReviewContext): ReviewResult {
  const hard = checkHardRules(bubbles, ctx);
  const soft = checkSoftRules(bubbles, ctx);
  const issues = dedupeIssues([...hard, ...soft]);
  return { ok: hard.length === 0, issues, hardFail: hard.length > 0 };
}

function dedupeIssues(issues: ReviewIssue[]): ReviewIssue[] {
  const seen = new Set<string>();
  const out: ReviewIssue[] = [];
  for (const issue of issues) {
    const key = `${issue.code}:${issue.detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(issue);
  }
  return out;
}

export function issuesToFeedback(issues: ReviewIssue[]): string {
  return issues.map((i) => `- ${i.code}: ${i.detail}`).join('\n');
}
