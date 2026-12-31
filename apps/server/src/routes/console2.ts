import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { TEMPLATE_REPLIES, type GoalView } from '@almost-real/shared';
import type { IdentityManager } from '../console/identityManager';
import {
  GOAL_TEMPLATES,
  activeGoalConflicts,
  createGoal,
  listGoalMoves,
  listGoals,
  updateGoal,
} from '../console/goals';
import {
  createDemand,
  deactivateDemand,
  getDemand,
  listDemands,
  recordDemandEvent,
  type DemandEvent,
} from '../console/demands';
import {
  deleteMemoryCard,
  deleteMemoryShard,
  exportMemory,
  importMemory,
  memoryOverview,
  memoryRetrievalTest,
  mergeMemoryShards,
  patchMemoryCard,
  patchMemoryShard,
  shardDetail,
} from '../console/memoryOps';
import { reviewBubbles } from '../engine/review';
import { loadInterests } from '../state/growth';
import { fail, pidOf } from './console';
import { addDays, dayKey } from '../time';

type AnyRequest = {
  params?: Record<string, string>;
  query?: Record<string, string>;
  body?: Record<string, any>;
};

function needManager(getManager: () => IdentityManager | null, reply: any): IdentityManager | null {
  const manager = getManager();
  if (!manager) fail(reply, 503, 'console_unavailable');
  return manager;
}

function recordPromptVersion(
  manager: IdentityManager,
  personaId: string,
  kind: string,
  content: string,
  now: number,
): void {
  manager.sqlite
    .prepare('UPDATE prompt_versions SET active = 0 WHERE persona_id = ? AND kind = ?')
    .run(personaId, kind);
  manager.sqlite
    .prepare(
      'INSERT INTO prompt_versions (id, persona_id, kind, content, active, created_at) VALUES (?, ?, ?, ?, 1, ?)',
    )
    .run(`pv-${randomUUID()}`, personaId, kind, content, now);
}

export function registerConsoleRoutes2(app: FastifyInstance, getManager: () => IdentityManager | null): void {
  // ---------- 暗线目标 ----------

  app.get('/api/console/goals', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const goals = listGoals(manager.sqlite, pid);
    return {
      goals,
      moves: listGoalMoves(manager.sqlite, pid),
      conflicts: activeGoalConflicts(goals),
      templates: GOAL_TEMPLATES,
    };
  });

  app.post('/api/console/goals', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const body = (request.body ?? {}) as any;
    const type = (body.type ?? body.template ?? 'relationship') as GoalView['type'];
    if (!['relationship', 'habit', 'self_disclosure', 'explicit'].includes(type))
      return fail(reply, 400, 'invalid_goal_type');
    const goal = createGoal(
      manager.sqlite,
      pid,
      {
        type,
        template: body.template,
        title: body.title,
        deadlineDays: body.deadlineDays,
        strategy: body.strategy,
        naturalnessCap: body.naturalnessCap,
        priority: body.priority,
      },
      Date.now(),
    );
    return { ok: true, goal, conflicts: activeGoalConflicts(listGoals(manager.sqlite, pid)) };
  });

  app.patch('/api/console/goals/:id', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as any;
    const goal = updateGoal(manager.sqlite, pid, id, body, Date.now());
    if (!goal) return fail(reply, 404, 'goal_not_found');
    return { ok: true, goal };
  });

  app.delete('/api/console/goals/:id', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const { id } = request.params as { id: string };
    const goal = updateGoal(manager.sqlite, pid, id, { status: 'abandoned' }, Date.now());
    if (!goal) return fail(reply, 404, 'goal_not_found');
    return { ok: true, goal };
  });

  // ---------- 要求 demands ----------

  app.get('/api/console/demands', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const demands = listDemands(manager.sqlite, pid);
    const events = manager.sqlite
      .prepare(
        'SELECT id, demand_id, ts, event, note FROM demand_events WHERE persona_id = ? ORDER BY ts DESC LIMIT 100',
      )
      .all(pid) as Record<string, unknown>[];
    return {
      demands,
      events: events.map((e) => ({
        id: e.id,
        demandId: e.demand_id,
        ts: Number(e.ts),
        event: e.event,
        note: e.note,
      })),
      maxActive: 3,
    };
  });

  app.post('/api/console/demands', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const body = (request.body ?? {}) as any;
    if (!body.text || !String(body.text).trim()) return fail(reply, 400, 'text_required');
    try {
      const demand = createDemand(
        manager.sqlite,
        pid,
        {
          text: String(body.text),
          frequency: body.frequency ?? 'once',
          occasion: body.occasion ?? '',
          reactionStrength: body.reactionStrength ?? 0.5,
        },
        Date.now(),
      );
      return { ok: true, demand };
    } catch (err) {
      return fail(reply, 400, (err as Error).message);
    }
  });

  app.post('/api/console/demands/:id/events', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as any;
    const event = String(body.event ?? 'rejected') as DemandEvent;
    if (!['raised', 'complied', 'rejected', 'compensated'].includes(event))
      return fail(reply, 400, 'invalid_event');
    if (!getDemand(manager.sqlite, pid, id)) return fail(reply, 404, 'demand_not_found');
    const demand = recordDemandEvent(manager.sqlite, pid, id, event, String(body.note ?? ''), Date.now());
    return { ok: true, demand };
  });

  app.post('/api/console/demands/:id/deactivate', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const { id } = request.params as { id: string };
    const demand = deactivateDemand(manager.sqlite, pid, id, Date.now());
    if (!demand) return fail(reply, 404, 'demand_not_found');
    return { ok: true, demand };
  });

  // ---------- 敏感词 ----------

  const sensitiveList = (manager: IdentityManager, pid: string) => {
    const rows = manager.sqlite
      .prepare('SELECT id, category, word FROM sensitive_words WHERE persona_id = ? ORDER BY category, word')
      .all(pid) as { id: string; category: string; word: string }[];
    return {
      hard: rows.filter((r) => r.category === 'hard'),
      soft: rows.filter((r) => r.category === 'soft'),
      taboo: rows.filter((r) => r.category === 'taboo'),
    };
  };

  app.get('/api/console/sensitive', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    return sensitiveList(manager, pid);
  });

  app.post('/api/console/sensitive', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const body = (request.body ?? {}) as any;
    const category = String(body.category ?? '');
    const word = String(body.word ?? '').trim();
    if (!['hard', 'soft', 'taboo'].includes(category) || !word) return fail(reply, 400, 'invalid_word');
    manager.sqlite
      .prepare(
        'INSERT OR IGNORE INTO sensitive_words (id, persona_id, category, word, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(`sw-${randomUUID()}`, pid, category, word, Date.now());
    return { ok: true, ...sensitiveList(manager, pid) };
  });

  app.delete('/api/console/sensitive/:id', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const { id } = request.params as { id: string };
    const row = manager.sqlite
      .prepare('SELECT category, word FROM sensitive_words WHERE id = ? AND persona_id = ?')
      .get(id, pid);
    if (!row) return fail(reply, 404, 'word_not_found');
    manager.sqlite.prepare('DELETE FROM sensitive_words WHERE id = ? AND persona_id = ?').run(id, pid);
    return { ok: true, ...sensitiveList(manager, pid) };
  });

  app.post('/api/console/sensitive/test', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const body = (request.body ?? {}) as any;
    const text = String(body.text ?? '');
    if (!text) return fail(reply, 400, 'text_required');
    const runtime = manager.runtimeFor(pid);
    const list = sensitiveList(manager, pid);
    const hard = list.hard.map((r) => r.word);
    const soft = list.soft.map((r) => r.word);
    const taboo = list.taboo.map((r) => r.word);
    const stage = runtime.relation().stage;
    const review = reviewBubbles([text], { stage, extraHardWords: hard, softWords: soft });
    const tabooHit = taboo.filter((w) => text.includes(w));
    const softHit = soft.filter((w) => text.includes(w));
    const blocked = review.issues.some((i) => i.severity === 'hard');
    let suggestion: string | null = null;
    if (blocked) {
      const candidates = TEMPLATE_REPLIES.filter(
        (t) => stage >= t.minStage && (t.maxStage === undefined || stage <= t.maxStage),
      )
        .map((t) => t.text)
        .concat(['哦', '嗯']);
      suggestion =
        candidates.find((c) =>
          reviewBubbles([c], { stage, extraHardWords: hard, softWords: soft }).issues.every(
            (i) => i.severity !== 'hard',
          ),
        ) ?? '哦';
    }
    return {
      text,
      blocked,
      wouldRewriteTo: suggestion,
      issues: review.issues,
      tabooHit,
      softHit,
      hardWords: hard,
      softWords: soft,
      tabooWords: taboo,
    };
  });

  app.get('/api/console/sensitive/export', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const list = sensitiveList(manager, pid);
    return {
      format: 'almost-real-sensitive/1',
      items: [...list.hard, ...list.soft, ...list.taboo].map(({ category, word }) => ({ category, word })),
    };
  });

  app.post('/api/console/sensitive/import', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const body = (request.body ?? {}) as any;
    const items = Array.isArray(body.items) ? (body.items as { category: string; word: string }[]) : [];
    let added = 0;
    for (const item of items) {
      if (!['hard', 'soft', 'taboo'].includes(item.category) || !item.word) continue;
      const res = manager.sqlite
        .prepare(
          'INSERT OR IGNORE INTO sensitive_words (id, persona_id, category, word, created_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(`sw-${randomUUID()}`, pid, item.category, item.word, Date.now());
      added += res.changes;
    }
    return { ok: true, added, ...sensitiveList(manager, pid) };
  });

  // ---------- 记忆管理 ----------

  app.get('/api/console/memory', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    return memoryOverview(manager.sqlite, pid);
  });

  app.get('/api/console/memory/shards/:id', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const detail = shardDetail(manager.sqlite, pid, (request.params as { id: string }).id);
    if (!detail) return fail(reply, 404, 'shard_not_found');
    return detail;
  });

  app.patch('/api/console/memory/shards/:id', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const body = (request.body ?? {}) as any;
    const shard = patchMemoryShard(
      manager.sqlite,
      pid,
      (request.params as { id: string }).id,
      { pinned: body.pinned, summary: body.summary, state: body.state },
      Date.now(),
    );
    if (!shard) return fail(reply, 404, 'shard_not_found');
    return { ok: true, shard };
  });

  app.delete('/api/console/memory/shards/:id', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const ok = deleteMemoryShard(manager.sqlite, pid, (request.params as { id: string }).id);
    if (!ok) return fail(reply, 404, 'shard_not_found');
    return { ok: true };
  });

  app.post('/api/console/memory/merge', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const body = (request.body ?? {}) as any;
    const merged = mergeMemoryShards(manager.sqlite, pid, Array.isArray(body.ids) ? body.ids : []);
    if (!merged) return fail(reply, 400, 'need_two_shards');
    return { ok: true, shard: merged };
  });

  app.post('/api/console/memory/retrieval-test', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const body = (request.body ?? {}) as any;
    const query = String(body.query ?? '').trim();
    if (!query) return fail(reply, 400, 'query_required');
    const runtime = manager.runtimeFor(pid);
    const card = runtime.card();
    const region = runtime.region();
    const dictionary = [
      ...loadInterests(manager.sqlite, pid).map((i) => i.node),
      ...region.places.flatMap((p) => [p.name, ...p.aliases]),
      ...card.catchphrases,
    ];
    return memoryRetrievalTest(manager.sqlite, pid, query, Date.now(), dictionary);
  });

  app.get('/api/console/memory/export', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    return exportMemory(manager.sqlite, pid);
  });

  app.post('/api/console/memory/import', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const body = (request.body ?? {}) as any;
    const pack = body.pack ?? body;
    if (!pack || (pack.format && pack.format !== 'almost-real-memory/1'))
      return fail(reply, 400, 'invalid_pack');
    const result = importMemory(manager.sqlite, pid, pack, Date.now());
    return { ok: true, ...result };
  });

  app.patch('/api/console/memory/cards/:id', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const body = (request.body ?? {}) as any;
    const ok = patchMemoryCard(manager.sqlite, pid, (request.params as { id: string }).id, body);
    if (!ok) return fail(reply, 404, 'card_not_found');
    return { ok: true };
  });

  app.delete('/api/console/memory/cards/:id', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const ok = deleteMemoryCard(manager.sqlite, pid, (request.params as { id: string }).id);
    if (!ok) return fail(reply, 404, 'card_not_found');
    return { ok: true };
  });

  // ---------- 提示词 ----------

  app.get('/api/console/prompts', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const runtime = manager.runtimeFor(pid);
    const loaded = manager.getLoadedConfig(pid);
    const versions = manager.sqlite
      .prepare(
        'SELECT id, kind, content, active, created_at FROM prompt_versions WHERE persona_id = ? ORDER BY created_at DESC LIMIT 60',
      )
      .all(pid) as Record<string, unknown>[];
    return {
      constitution: runtime.constitutionText(),
      constitutionOverride: loaded.config.prompts.constitutionOverride,
      expressTemplateOverride: loaded.config.prompts.expressTemplateOverride,
      reviewRulesEnabled: loaded.config.prompts.reviewRulesEnabled,
      versions: versions.map((v) => ({
        id: v.id,
        kind: v.kind,
        content: v.content,
        active: Number(v.active) === 1,
        createdAt: Number(v.created_at),
      })),
      configVersion: loaded.version,
      model: loaded.config.model,
    };
  });

  app.patch('/api/console/prompts', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const body = (request.body ?? {}) as any;
    const patch: any = { prompts: {} };
    if (body.constitutionOverride !== undefined)
      patch.prompts.constitutionOverride = String(body.constitutionOverride);
    if (body.expressTemplateOverride !== undefined)
      patch.prompts.expressTemplateOverride = String(body.expressTemplateOverride);
    if (body.reviewRulesEnabled !== undefined) patch.prompts.reviewRulesEnabled = body.reviewRulesEnabled;
    const result = manager.updateConfig(pid, patch, Date.now(), '修改提示词');
    const now = Date.now();
    if (body.constitutionOverride !== undefined)
      recordPromptVersion(manager, pid, 'constitution_override', String(body.constitutionOverride), now);
    if (body.expressTemplateOverride !== undefined)
      recordPromptVersion(
        manager,
        pid,
        'express_template_override',
        String(body.expressTemplateOverride),
        now,
      );
    if (body.reviewRulesEnabled !== undefined)
      recordPromptVersion(manager, pid, 'review_rules', JSON.stringify(body.reviewRulesEnabled), now);
    return { ok: true, config: result.loaded.config, changedPaths: result.changedPaths };
  });

  app.post('/api/console/prompts/preview', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const body = (request.body ?? {}) as any;
    const kind = body.kind === 'express' ? 'express' : 'decide';
    const text = String(body.text ?? '在干嘛');
    const runtime = manager.runtimeFor(pid);
    const preview = runtime.previewPrompt(kind, text, Date.now());
    const tokenNote =
      'token 由 estimateTokens(字符数/1.6) 估算；mock 调用使用同一估算器记账，真实 API 以 usage 为准';
    return { ...preview, tokenNote };
  });

  app.get('/api/console/prompts/versions/:id/diff', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const id = (request.params as { id: string }).id;
    const row = manager.sqlite
      .prepare('SELECT id, kind, content, created_at FROM prompt_versions WHERE id = ? AND persona_id = ?')
      .get(id, pid) as { content: string; kind: string } | undefined;
    if (!row) return fail(reply, 404, 'version_not_found');
    const loaded = manager.getLoadedConfig(pid);
    const current =
      row.kind === 'constitution_override'
        ? loaded.config.prompts.constitutionOverride
        : row.kind === 'express_template_override'
          ? loaded.config.prompts.expressTemplateOverride
          : JSON.stringify(loaded.config.prompts.reviewRulesEnabled);
    const oldLines = current.split('\n');
    const newLines = row.content.split('\n');
    return {
      kind: row.kind,
      removed: oldLines.filter((l) => !newLines.includes(l)),
      added: newLines.filter((l) => !oldLines.includes(l)),
      current,
      version: row.content,
    };
  });

  app.post('/api/console/prompts/versions/:id/rollback', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const id = (request.params as { id: string }).id;
    const row = manager.sqlite
      .prepare('SELECT id, kind, content FROM prompt_versions WHERE id = ? AND persona_id = ?')
      .get(id, pid) as { kind: string; content: string } | undefined;
    if (!row) return fail(reply, 404, 'version_not_found');
    const patch: any = { prompts: {} };
    if (row.kind === 'constitution_override') patch.prompts.constitutionOverride = row.content;
    else if (row.kind === 'express_template_override') patch.prompts.expressTemplateOverride = row.content;
    else {
      try {
        patch.prompts.reviewRulesEnabled = JSON.parse(row.content);
      } catch {
        return fail(reply, 400, 'invalid_rules');
      }
    }
    const result = manager.updateConfig(pid, patch, Date.now(), `回滚提示词 ${row.kind}`);
    recordPromptVersion(manager, pid, row.kind, row.content, Date.now());
    return { ok: true, config: result.loaded.config };
  });

  // ---------- 兴趣 ----------

  app.get('/api/console/interests', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const config = manager.getLoadedConfig(pid).config;
    const rows = manager.sqlite
      .prepare(
        'SELECT node, depth, weight, source, last_touched FROM interest_graph WHERE persona_id = ? ORDER BY depth DESC, weight DESC',
      )
      .all(pid) as Record<string, unknown>[];
    const seeds = manager.sqlite
      .prepare(
        'SELECT id, date, source, text, weight, used FROM topic_seeds WHERE persona_id = ? ORDER BY date DESC, weight DESC LIMIT 60',
      )
      .all(pid) as Record<string, unknown>[];
    return {
      graph: rows.map((r) => ({
        node: String(r.node),
        depth: Number(r.depth),
        weight: Number(r.weight),
        source: String(r.source),
        lastTouched: Number(r.last_touched),
      })),
      configDeep: config.interests.deep,
      configShallow: config.interests.shallow,
      blacklist: config.interests.blacklist,
      seeds,
    };
  });

  app.post('/api/console/interests', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const body = (request.body ?? {}) as any;
    const name = String(body.name ?? '').trim();
    const depth = body.depth === 'shallow' ? 'shallow' : 'deep';
    if (!name) return fail(reply, 400, 'name_required');
    const loaded = manager.getLoadedConfig(pid);
    const cfg = loaded.config;
    const patch: any = { interests: {} };
    if (depth === 'deep') {
      const deep = cfg.interests.deep.filter((d) => d.name !== name);
      deep.push({ name, weight: Number(body.weight ?? 0.9), related: body.related ?? [] });
      if (deep.length > 8) deep.shift();
      patch.interests.deep = deep;
      if (body.related) patch.interests.blacklist = (cfg.interests.blacklist ?? []).filter((b) => b !== name);
    } else {
      const shallow = [...new Set([...cfg.interests.shallow, name])].slice(0, 20);
      patch.interests.shallow = shallow;
    }
    manager.updateConfig(pid, patch, Date.now(), `新增${depth === 'deep' ? '深' : '浅'}兴趣：${name}`);
    manager.sqlite
      .prepare(
        `INSERT INTO interest_graph (id, persona_id, node, depth, weight, source, last_touched)
         VALUES (?, ?, ?, ?, ?, 'console', ?)
         ON CONFLICT(id) DO UPDATE SET depth = excluded.depth, weight = excluded.weight, last_touched = excluded.last_touched`,
      )
      .run(
        `interest-${pid}-${name}`,
        pid,
        name,
        depth === 'deep' ? 3 : 2,
        depth === 'deep' ? 0.9 : 0.4,
        Date.now(),
      );
    // 让“24 小时内主动提起”可发生：插入今日高权重种子
    const date = dayKey(Date.now());
    const text = `突然有点想${name}了`;
    for (const d of [date, addDays(date, 1)]) {
      const exists = manager.sqlite
        .prepare('SELECT 1 FROM topic_seeds WHERE persona_id = ? AND date = ? AND text = ?')
        .get(pid, d, text);
      if (!exists) {
        manager.sqlite
          .prepare(
            'INSERT INTO topic_seeds (id, persona_id, date, source, text, weight, used) VALUES (?, ?, ?, ?, ?, ?, 0)',
          )
          .run(`seed-${randomUUID()}`, pid, d, 'interest', text, 0.95);
      }
    }
    manager.refreshRuntime(pid);
    return { ok: true, interest: { name, depth }, seedText: text };
  });

  app.delete('/api/console/interests/:name', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const name = decodeURIComponent((request.params as { name: string }).name);
    const loaded = manager.getLoadedConfig(pid);
    const cfg = loaded.config;
    manager.updateConfig(
      pid,
      {
        interests: {
          deep: cfg.interests.deep.filter((d) => d.name !== name),
          shallow: cfg.interests.shallow.filter((s) => s !== name),
        },
      },
      Date.now(),
      `移除兴趣：${name}`,
    );
    manager.sqlite.prepare('DELETE FROM interest_graph WHERE persona_id = ? AND node = ?').run(pid, name);
    manager.refreshRuntime(pid);
    return { ok: true };
  });

  app.post('/api/console/interests/blacklist', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const body = (request.body ?? {}) as any;
    const word = String(body.word ?? '').trim();
    if (!word) return fail(reply, 400, 'word_required');
    const cfg = manager.getLoadedConfig(pid).config;
    const blacklist = [...new Set([...cfg.interests.blacklist, word])].slice(0, 30);
    manager.updateConfig(pid, { interests: { blacklist } }, Date.now(), `黑名单：${word}`);
    return { ok: true, blacklist };
  });

  app.delete('/api/console/interests/blacklist/:word', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const word = decodeURIComponent((request.params as { word: string }).word);
    const cfg = manager.getLoadedConfig(pid).config;
    const blacklist = cfg.interests.blacklist.filter((w) => w !== word);
    manager.updateConfig(pid, { interests: { blacklist } }, Date.now(), `移除黑名单：${word}`);
    return { ok: true, blacklist };
  });
}
