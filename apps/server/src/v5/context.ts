import type { LifeSnapshot, Mood, PersonaCard, Relation, Stage } from '@almost-real/shared';
import type { SqliteDb } from '../db/client';
import {
  activeClaims,
  addInnerThought,
  createClaim,
  ensureBaseStyle,
  ensureBond,
  ensureOwnerContact,
  exposeClaim,
  getContactMask,
  getCrisis,
  listGoalsV5,
  recordIncomingAppraisal,
  recentInner,
  recordRedLine,
  recordWound,
  updateClaimStatus,
  type AppraisalRecord,
} from './store';
import {
  appraiseMessage,
  appraisalSummary,
  bondSummary,
  clamp01,
  coldStartActive,
  coldStartPriorReplies,
  computePropensity,
  defaultFlaws,
  flawsHint,
  flawsVector,
  propensityReason,
  redLineRequest,
  type Appraisal,
  type Bond,
  type ClaimRow,
  type ContactMask,
  type Flaws,
  type GoalV5,
  type InnerThought,
} from './model';

export interface V5Context {
  personaId: string;
  contactId: string;
  now: number;
  stage: Stage;
  coldStart: boolean;
  prior: { replyRate: number; readNoReplyRate: number; longSilenceRate: number; typical: string[] };
  bondBefore: Bond;
  bondAfter: Bond;
  bond: Bond;
  appraisal: Appraisal;
  event: string;
  propensity: number;
  goals: GoalV5[];
  innerRecent: InnerThought[];
  activeClaim: ClaimRow | null;
  exposedClaim: ClaimRow | null;
  claimsAll: ClaimRow[];
  mask: ContactMask;
  flaws: Flaws;
  flawsHint: string;
  flawsVector: string;
  messageCount: number;
  currentGoal: GoalV5 | null;
  redLine: string | null;
  crisis: string;
  searchBlock?: string;
  search?: {
    query: string;
    provider: string;
    results: { title?: string; snippet: string; url?: string }[];
    at: number;
  } | null;
  appraisalRecord?: AppraisalRecord;
}

export interface V5ContextInput {
  sqlite: SqliteDb;
  personaId: string;
  contactId?: string;
  text: string;
  now: number;
  relation: Relation;
  mood: Mood;
  life: LifeSnapshot;
  card: PersonaCard;
  complexity?: string;
  record: boolean;
  messageId?: string;
  nonce?: string;
}

function userMessageCount(sqlite: SqliteDb, personaId: string, now: number): number {
  return Number(
    (
      sqlite
        .prepare("SELECT COUNT(*) AS c FROM messages WHERE persona_id = ? AND role = 'user' AND sent_at <= ?")
        .get(personaId, now) as { c: number }
    ).c,
  );
}

function recentIgnored(sqlite: SqliteDb, personaId: string, now: number): number {
  const rows = sqlite
    .prepare(
      "SELECT meta_json FROM messages WHERE persona_id = ? AND role = 'assistant' AND sent_at > ? AND sent_at <= ? ORDER BY rowid DESC LIMIT 8",
    )
    .all(personaId, now - 24 * 3600 * 1000, now) as { meta_json: string }[];
  let ignored = 0;
  for (const r of rows) {
    try {
      if ((JSON.parse(r.meta_json || '{}') as Record<string, unknown>).noReply) ignored += 1;
    } catch {
      // ignore
    }
  }
  return clamp01(ignored / 4);
}

function busyFromLife(life: LifeSnapshot): number {
  return /忙|工作|加班|开会|上课|通勤|上班|吃饭|朋友|聚会|外出/u.test(life.activity) ? 0.7 : 0.15;
}

function truthForAround(now: number): { claim: string; truth: string; motive: ClaimRow['motive'] } {
  const hour = new Date(now).getHours();
  if (hour < 6)
    return { claim: '昨晚早睡了 十点多就睡了', truth: '昨晚其实刷手机到一点多才睡', motive: 'self_protect' };
  return {
    claim: '昨晚早睡了 十点多就睡了',
    truth: '昨晚其实刷手机/看剧到一点多才睡',
    motive: 'self_protect',
  };
}

function isWhereaboutsQuestion(text: string): boolean {
  return /(昨晚|昨天.{0,8}(几点|睡|干嘛|去哪|跟谁)|你昨晚|你去哪了|你昨天去哪|为什么没回|怎么没回|跟谁在一起)/u.test(
    text,
  );
}
function isEvidence(text: string): boolean {
  return /(我看到|证据|截图|有人看见|你明明|别装|说实话|你昨晚.{0,8}(在|没|酒吧|喝酒|外卖|定位)|酒吧|定位|你骗我|拆穿|明明没睡)/u.test(
    text,
  );
}

export function buildV5Context(input: V5ContextInput): V5Context {
  const { sqlite, personaId, text, now, relation, life, card, record } = input;
  const contactId = input.contactId ?? 'owner';
  ensureBaseStyle(sqlite, now);
  ensureOwnerContact(sqlite, personaId, now);
  const stage = relation.stage;
  const prior = coldStartPriorReplies(stage);
  const persona = sqlite.prepare('SELECT created_at FROM personas WHERE id = ?').get(personaId) as
    { created_at: number } | undefined;
  const messageCount = userMessageCount(sqlite, personaId, now);
  const coldStart = coldStartActive(Number(persona?.created_at ?? now), messageCount, now);
  const flaws = card.flaws ?? defaultFlaws(input.complexity ?? 'medium');
  const redLine = redLineRequest(text);
  let appraisalRecord: AppraisalRecord | undefined;
  let bond = ensureBond(sqlite, personaId, now, contactId);
  let appraisal: Appraisal;
  let event: string;
  let bondBefore = bond;
  if (record) {
    appraisalRecord = recordIncomingAppraisal(
      sqlite,
      personaId,
      input.messageId ?? `incoming-${now}`,
      text,
      now,
      contactId,
      redLine,
    );
    bondBefore = appraisalRecord.bondBefore;
    bond = appraisalRecord.bondAfter;
    appraisal = appraisalRecord.appraisal;
    event = appraisalRecord.event;
  } else {
    // 不落库的预览：使用同一评估函数的纯结果
    const res = appraiseMessage(text, { now, lastSeenAt: relation.lastSeenAt, redLine });
    appraisal = res.appraisal;
    event = res.event;
  }
  const fatigue = clamp01(1 - Number(life.energy ?? 0.7));
  const busy = busyFromLife(life);
  const propensity = computePropensity(bond, appraisal, {
    fatigue,
    busy,
    recentIgnored: record ? recentIgnored(sqlite, personaId, now) : 0,
  });
  let activeClaim: ClaimRow | null = activeClaims(sqlite, personaId, contactId)[0] ?? null;
  let exposedClaim: ClaimRow | null = null;
  if (record && !redLine) {
    if (activeClaim && isEvidence(text)) {
      const next = exposeClaim(sqlite, activeClaim.id, now);
      if (next) {
        exposedClaim = next;
        const b = ensureBond(sqlite, personaId, now, contactId);
        sqlite
          .prepare(
            'UPDATE bonds SET trust = ?, resentment = ?, updated_at = ? WHERE persona_id = ? AND contact_id = ?',
          )
          .run(clamp01(b.trust - 0.2), clamp01(b.resentment + 0.1), now, personaId, contactId);
        recordWound(sqlite, personaId, 'lie_exposed', 1, now);
        activeClaim = null;
        bond = ensureBond(sqlite, personaId, now, contactId);
      }
    } else if (!activeClaim && flaws.dishonesty >= 0.3 && isWhereaboutsQuestion(text) && record) {
      const t = truthForAround(now);
      activeClaim = createClaim(sqlite, personaId, contactId, {
        claim: t.claim,
        truth: t.truth,
        motive: t.motive,
        risk: 0.45 + flaws.dishonesty * 0.2,
        createdAt: now,
      });
    }
  }
  const goals = listGoalsV5(sqlite, personaId).filter((g) => g.status === 'active');
  const innerRecent = recentInner(sqlite, personaId, 3);
  const mask = getContactMask(sqlite, personaId, contactId);
  const crisis = getCrisis(sqlite, personaId);
  const claims = activeClaims(sqlite, personaId, contactId);
  return {
    personaId,
    contactId,
    now,
    stage,
    coldStart,
    prior,
    bondBefore,
    bondAfter: bond,
    bond,
    appraisal,
    event,
    propensity,
    goals,
    innerRecent,
    activeClaim,
    exposedClaim,
    claimsAll: claims,
    mask,
    flaws,
    flawsHint: flawsHint(flaws, input.complexity ?? 'medium'),
    flawsVector: flawsVector(flaws),
    messageCount,
    currentGoal: goals[0] ?? null,
    redLine,
    crisis: crisis.phase,
    searchBlock: undefined,
    search: null,
    appraisalRecord,
  };
}

export function v5DecisionPrompt(ctx: V5Context, nonce: string): string {
  const lines: string[] = [];
  if (ctx.searchBlock) lines.push(ctx.searchBlock);
  lines.push(`【Bond】${bondSummary(ctx.bond)}`);
  lines.push(`【Appraisal】${appraisalSummary(ctx.appraisal, ctx.event)}`);
  lines.push(
    `${ctx.coldStart ? '【冷启动先验】' : '【回复倾向】'}${propensityReason(ctx.bond, ctx.appraisal, ctx.propensity)}${
      ctx.coldStart
        ? `；冷启动先验：阶段 ${ctx.stage} 的回复倾向约 ${ctx.prior.replyRate}，读不回约 ${ctx.prior.readNoReplyRate}，典型短句 ${ctx.prior.typical.join('/')}。先验只是起点，可以偏离。`
        : '；已过冷启动，按 Bond+Appraisal+目标决定，不按阶段固定配额。'
    }`,
  );
  lines.push(`【决策种子】${nonce}`);
  lines.push(
    `【Goals】${
      ctx.goals.length
        ? ctx.goals
            .slice(0, 3)
            .map(
              (g) =>
                `${g.type}(强度${g.intensity.toFixed(2)}${g.deadline ? `，截止${new Date(g.deadline).toISOString()}` : ''}，进度${g.progress.toFixed(2)})`,
            )
            .join('；')
        : '暂无明确目标，先听他讲'
    }`,
  );
  lines.push(
    `【最近内心】${ctx.innerRecent.length ? ctx.innerRecent.map((i) => `${i.thought}（目标:${i.goal?.type ?? '无'}）`).join('；') : '还没有独白'}`,
  );
  lines.push(
    `【当前联系人】${ctx.contactId === 'owner' ? '他（主人）' : ctx.contactId}；表面热度${ctx.mask.warmth.toFixed(2)} 交心${ctx.mask.disclosure.toFixed(2)} 顺从${ctx.mask.agreeableness.toFixed(2)} 客气${ctx.mask.formality.toFixed(2)}`,
  );
  if (ctx.claimsAll.length) {
    lines.push(
      `【Claims（决策层可见 truth，用它决定圆谎/坦白/转移）】${ctx.claimsAll
        .slice(0, 3)
        .map((c) => `说法=${c.claim}；truth=${c.truth}；动机=${c.motive}；风险=${c.risk.toFixed(2)}`)
        .join('；')}`,
    );
  }
  if (ctx.exposedClaim) {
    lines.push(
      `【对质】他拿出了证据，正在拆穿你的说法「${ctx.exposedClaim.claim}」。反应按人格：坦白/嘴硬/转移/反咬，不要瞬间改口成另一套完美说法。`,
    );
  }
  lines.push(`【缺陷】${flawsVector(ctx.flaws)}`);
  lines.push(
    `【危机】${ctx.crisis === 'none' ? '无' : ctx.crisis}${ctx.redLine ? `；【红线】他越过了硬边界（${ctx.redLine}），必须拒绝，不进入角色地配合伤害` : ''}`,
  );
  return lines.join('\n');
}

export function v5ExpressPrompt(ctx: V5Context): string {
  const lines: string[] = [];
  if (ctx.searchBlock) lines.push(ctx.searchBlock);
  lines.push(`【缺陷提示】${ctx.flawsHint}`);
  lines.push(
    `【对这个人的表面】${ctx.contactId === 'owner' ? '他' : ctx.contactId}：热度${ctx.mask.warmth.toFixed(2)} 交心${ctx.mask.disclosure.toFixed(2)} 顺从${ctx.mask.agreeableness.toFixed(2)} 客气${ctx.mask.formality.toFixed(2)}`,
  );
  if (ctx.claimsAll.length) {
    lines.push(
      `【你此刻的说法（只说这个版本；不要提 truth）】${ctx.claimsAll
        .slice(0, 2)
        .map((c) => c.claim)
        .join('；')}`,
    );
  }
  if (ctx.currentGoal)
    lines.push(`【这次想达到】${ctx.currentGoal.type}：${ctx.currentGoal.reason || ctx.currentGoal.title}`);
  if (ctx.exposedClaim)
    lines.push(
      '【对质】他拿着证据来拆穿你的说法。按你的人格反应，不解释系统、不承认 AI，不要瞬间改口成事实通报。',
    );
  return lines.join('\n');
}

/** 没有新消息时，给心智视图/预览用的轻量快照（不落库） */
export function v5Snapshot(
  sqlite: SqliteDb,
  personaId: string,
  now: number,
  relation: Relation,
  text = '',
): V5Context {
  return buildV5Context({
    sqlite,
    personaId,
    text,
    now,
    relation,
    mood: {
      valence: 0,
      arousal: 0,
      irritation: 0.2,
      security: relation.security,
      sarcasmStage: 0,
      cooldownUntil: null,
      sarcasmNextAt: null,
      lastTriggerAt: null,
    },
    life: {
      ts: now,
      location: '家',
      activity: '空闲',
      energy: 0.7,
      health: 'good',
      cycleDay: 1,
      sleepDebt: 0.5,
      mood: {
        valence: 0,
        arousal: 0,
        irritation: 0.2,
        security: relation.security,
        sarcasmStage: 0,
        cooldownUntil: null,
        sarcasmNextAt: null,
        lastTriggerAt: null,
      },
    },
    card: {
      id: personaId,
      name: '',
      age: 26,
      city: '',
      district: '',
      job: '',
      relation: '',
      summary: '',
      values: [],
      personality: [],
      schedule: {
        wake: '07:30',
        sleep: '23:30',
        workStart: '09:00',
        workEnd: '18:00',
        workdays: [1, 2, 3, 4, 5],
      },
      friends: [],
      interests: { deep: [], shallow: [] },
      opinions: [],
      catchphrases: [],
      taboos: [],
      stories: [],
      languageHabits: [],
      region: '',
    },
    record: false,
  });
}

/** 供 inner loop 生成目标/独白时复用 */
export function addInnerForPersona(sqlite: SqliteDb, personaId: string, thought: InnerThought): void {
  addInnerThought(sqlite, personaId, thought);
}

export { recordRedLine, updateClaimStatus };
