import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { HABITAT_CATALOG } from '@almost-real/shared';
import type { IdentityManager } from '../console/identityManager';
import { diffPaths, getConfigVersion, listConfigVersions } from '../console/config';
import { getBinding, listBindings } from '../console/platform';
import { type WorkshopFile } from '../console/workshop';
import { V4Error, createV4Identity } from '../console/v4Service';
import { saveAvatar } from '../console/pack';
import { OpenAiCompatBackend } from '../llm/client';
import { seededRng } from '../rng';
import { dayKey } from '../time';
import { config as envConfig } from '../config';

type AnyRequest = {
  params?: Record<string, string>;
  query?: Record<string, string>;
  body?: Record<string, any>;
};

function pidOf(request: AnyRequest, manager: IdentityManager): string {
  const fromBody = request.body?.personaId;
  const fromQuery = request.query?.personaId;
  return String(fromBody ?? fromQuery ?? manager.getActiveId() ?? 'linwan');
}

function fail(reply: any, status: number, error: string, extra: Record<string, unknown> = {}) {
  return reply.status(status).send({ error, ...extra });
}

function persistEnvKey(envName: string, apiKey: string): void {
  if (!envName || !apiKey) return;
  process.env[envName] = apiKey;
  const envPath = path.join(envConfig.repoRoot, '.env');
  let lines: string[] = [];
  try {
    if (fs.existsSync(envPath)) lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  } catch {
    lines = [];
  }
  const idx = lines.findIndex((l) => l.startsWith(`${envName}=`));
  const line = `${envName}=${apiKey}`;
  if (idx >= 0) lines[idx] = line;
  else lines.push(line);
  try {
    fs.writeFileSync(envPath, `${lines.filter((l) => l !== undefined).join('\n')}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch {
    // .env 写入失败不阻断（仅在内存使用）
  }
}

async function testModelConnection(model: {
  provider: string;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  apiKeyEnv?: string;
  timeoutMs?: number;
}): Promise<{ ok: boolean; error?: string; latencyMs?: number; provider: string; model: string }> {
  const provider = model.provider === 'openai-compat' ? 'openai-compat' : 'mock';
  const modelName = model.model || 'deepseek-flash';
  if (provider === 'mock') return { ok: true, provider, model: modelName, latencyMs: 1 };
  const envName = model.apiKeyEnv || 'LLM_API_KEY';
  const apiKey = model.apiKey || process.env[envName] || '';
  if (!apiKey) return { ok: false, provider, model: modelName, error: 'missing_api_key' };
  const backend = new OpenAiCompatBackend({
    baseUrl: model.baseUrl || envConfig.llm.baseUrl,
    apiKey,
    model: modelName,
    timeoutMs: Math.min(15000, model.timeoutMs ?? 15000),
    thinkingOffJson: '',
    inputPricePerM: 0,
    outputPricePerM: 0,
  });
  try {
    const res = await backend.chat({
      layer: 'connection_test',
      system: '你是连通性测试，只输出 JSON。',
      user: '只输出 {"ok":true}',
      temperature: 0,
      maxTokens: 20,
      json: true,
    });
    return { ok: true, provider, model: modelName, latencyMs: res.latencyMs };
  } catch (err) {
    return { ok: false, provider, model: modelName, error: (err as Error).message.slice(0, 200) };
  }
}

export function registerConsoleRoutes(app: FastifyInstance, getManager: () => IdentityManager | null): void {
  const need = (reply: any): IdentityManager | null => {
    const manager = getManager();
    if (!manager) {
      fail(reply, 503, 'console_unavailable');
      return null;
    }
    return manager;
  };

  // ---------- 健康 / 身份 ----------

  app.get('/api/identities', async (_request, reply) => {
    const manager = need(reply);
    if (!manager) return;
    return { items: manager.listIdentities(), activeId: manager.getActiveId() };
  });

  app.post('/api/identities', async (_request, reply) => {
    // R4：旧身份只读；新身份统一走 /api/v4/identities 并进入孵化
    return fail(reply, 404, 'identity_creation_moved_to_v4');
  });

  app.post('/api/identities/:id/clone', async (request, reply) => {
    const manager = need(reply);
    if (!manager) return;
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { name?: string };
    try {
      const source = manager.listIdentities().find((i) => i.id === id);
      if (!source) return fail(reply, 404, 'identity_not_found');
      const sourceCfg = manager.getLoadedConfig(id);
      if (sourceCfg.config.v4?.enabled) return fail(reply, 400, 'clone_v4_identity_not_allowed');
      const cloned = manager.cloneIdentity(id, (body.name ?? `${source.name} 2`).trim());
      return { ok: true, identity: cloned };
    } catch (err) {
      return fail(reply, 400, (err as Error).message);
    }
  });

  app.post('/api/identities/:id/activate', async (request, reply) => {
    const manager = need(reply);
    if (!manager) return;
    const { id } = request.params as { id: string };
    try {
      manager.setActiveId(id);
      return { ok: true, activeId: id };
    } catch (err) {
      return fail(reply, 404, (err as Error).message);
    }
  });

  // ---------- onboarding ----------

  app.get('/api/onboarding', async (_request, reply) => {
    const manager = need(reply);
    if (!manager) return;
    const activeId = manager.getActiveId();
    const loaded = activeId ? manager.getLoadedConfig(activeId) : null;
    return {
      identities: manager.listIdentities(),
      activeId,
      onboarding: loaded?.config.onboarding ?? null,
      model: loaded?.config.model ?? null,
      platforms: HABITAT_CATALOG,
      bindings: activeId ? listBindings(manager.sqlite, activeId) : [],
    };
  });

  app.post('/api/onboarding/test-model', async (request, _reply) => {
    const body = (request.body ?? {}) as { model?: any };
    const model = body.model ?? body;
    const result = await testModelConnection({
      provider: model.provider,
      baseUrl: model.baseUrl,
      model: model.model,
      apiKey: model.apiKey,
      apiKeyEnv: model.apiKeyEnv,
      timeoutMs: model.timeoutMs,
    });
    if (result.ok && model.apiKey) persistEnvKey(model.apiKeyEnv || 'LLM_API_KEY', model.apiKey);
    return result;
  });

  app.post('/api/onboarding/complete', async (request, reply) => {
    const manager = need(reply);
    if (!manager) return;
    // R4：旧 v3 向导不再创建无孵化、无复杂度的身份；内部强制创建 v4 身份并进入孵化
    const body = (request.body ?? {}) as any;
    const name = String(body.name ?? '').trim();
    if (!name) return fail(reply, 400, 'name_required');
    const model = body.model ?? {};
    if (model.provider === 'openai-compat') {
      const key = model.apiKey || process.env[model.apiKeyEnv || 'LLM_API_KEY'];
      if (!key) return fail(reply, 400, 'model_connection_required');
      const test = await testModelConnection({ ...model, apiKey: key });
      if (!test.ok) return fail(reply, 400, 'model_connection_failed', { detail: test.error });
    }
    const requestedPlatform = String(body.habitatPlatform ?? 'local');
    const activeId = manager.getActiveId() ?? 'linwan';
    if (requestedPlatform !== 'local' && requestedPlatform !== 'pwa') {
      const binding = getBinding(manager.sqlite, activeId, requestedPlatform);
      if (!binding || binding.status !== 'connected') return fail(reply, 400, 'habitat_not_connected');
    }
    const platform = ['local', 'pwa'].includes(requestedPlatform) ? 'telegram' : requestedPlatform;
    if (!['telegram', 'dingtalk', 'wechat-ilink', 'qq', 'whatsapp', 'line'].includes(platform)) {
      return fail(reply, 400, 'unknown_platform');
    }
    const feedFiles: WorkshopFile[] = !body.skipFeed && Array.isArray(body.feedFiles) ? body.feedFiles : [];
    const source =
      feedFiles.length > 0
        ? { mode: 'persona' as const, files: feedFiles }
        : { mode: 'auto' as const, stylePack: 'gentle' };
    try {
      const created = createV4Identity(
        manager,
        {
          basic: { name, age: 26, gender: 'unspecified' },
          complexity: 'medium',
          models: {
            frontstage: {
              provider: model.provider === 'openai-compat' ? 'openai-compat' : 'mock',
              baseUrl: model.baseUrl,
              model: model.model,
              apiKey: model.apiKey,
              apiKeyEnv: model.apiKeyEnv || 'LLM_API_KEY',
            },
            backstage: null,
          },
          relation: { initial: 'stranger', originText: '我们在网上认识的，刚开始聊天。', template: 'online' },
          platform: { platform, mode: 'official' },
          source,
        },
        Date.now(),
      );
      return {
        ok: true,
        identity: created.identity,
        job: created.job,
        feedApplied: feedFiles.length > 0,
        deprecation: 'v3.5 onboarding 已并入 v4：身份立即进入后台孵化，完成前聊天锁定',
      };
    } catch (err) {
      if (err instanceof V4Error) return fail(reply, err.status, err.message);
      return fail(reply, 400, (err as Error).message);
    }
  });

  // ---------- 控制台配置 ----------

  app.get('/api/console/config', async (request, reply) => {
    const manager = need(reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const loaded = manager.getLoadedConfig(pid);
    return {
      personaId: pid,
      config: loaded.config,
      defaults: loaded.defaults,
      deviations: loaded.deviations,
      deviationCount: loaded.deviations.length,
      sources: loaded.sources,
      feed: loaded.feed,
      version: loaded.version,
      updatedAt: loaded.updatedAt,
      identities: manager.listIdentities(),
    };
  });

  app.patch('/api/console/config', async (request, reply) => {
    const manager = need(reply);
    if (!manager) return;
    const body = (request.body ?? {}) as { personaId?: string; patch?: any; summary?: string };
    const pid = pidOf(request as AnyRequest, manager);
    if (!body.patch || typeof body.patch !== 'object') return fail(reply, 400, 'patch_required');
    if (body.patch.model?.provider && !['mock', 'openai-compat'].includes(body.patch.model.provider)) {
      return fail(reply, 400, 'invalid_provider');
    }
    try {
      const before = manager.getLoadedConfig(pid);
      const result = manager.updateConfig(pid, body.patch, Date.now(), body.summary);
      if (JSON.stringify(before.config.model) !== JSON.stringify(result.loaded.config.model)) {
        manager.refreshRuntime(pid);
      }
      return {
        ok: true,
        config: result.loaded.config,
        changedPaths: result.changedPaths,
        deviationCount: result.loaded.deviations.length,
        deviations: result.loaded.deviations,
        version: result.version,
      };
    } catch (err) {
      return fail(reply, 400, (err as Error).message);
    }
  });

  app.post('/api/console/reset', async (request, reply) => {
    const manager = need(reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const loaded = manager.resetConfig(pid, Date.now());
    return { ok: true, config: loaded.config, deviationCount: 0, version: loaded.version };
  });

  app.get('/api/console/versions', async (request, reply) => {
    const manager = need(reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const loaded = manager.getLoadedConfig(pid);
    return { currentVersion: loaded.version, versions: listConfigVersions(manager.sqlite, pid) };
  });

  app.get('/api/console/versions/:version/diff', async (request, reply) => {
    const manager = need(reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const version = Number((request.params as { version: string }).version);
    const target = getConfigVersion(manager.sqlite, pid, version);
    if (!target) return fail(reply, 404, 'version_not_found');
    const current = manager.getLoadedConfig(pid).config;
    const changed = diffPaths(current, target.config);
    const currentLeaves = changed.map((p) => ({
      path: p,
      current: pathValue(current, p),
      target: pathValue(target.config, p),
    }));
    return {
      version,
      summary: target.summary,
      createdAt: target.createdAt,
      changedPaths: changed,
      changes: currentLeaves,
    };
  });

  app.post('/api/console/rollback', async (request, reply) => {
    const manager = need(reply);
    if (!manager) return;
    const body = (request.body ?? {}) as { personaId?: string; version?: number };
    const pid = pidOf(request as AnyRequest, manager);
    if (!body.version) return fail(reply, 400, 'version_required');
    const target = getConfigVersion(manager.sqlite, pid, Number(body.version));
    if (!target) return fail(reply, 404, 'version_not_found');
    const result = manager.updateConfig(pid, target.config, Date.now(), `回滚到 v${body.version}`);
    return {
      ok: true,
      config: result.loaded.config,
      version: result.version,
      deviationCount: result.loaded.deviations.length,
    };
  });

  // ---------- 头像 ----------

  app.post('/api/console/avatar', async (request, reply) => {
    const manager = need(reply);
    if (!manager) return;
    const body = (request.body ?? {}) as { personaId?: string; dataUrl?: string };
    const pid = pidOf(request as AnyRequest, manager);
    const loaded = manager.getLoadedConfig(pid);
    try {
      let url: string;
      if (body.dataUrl) {
        url = saveAvatar(pid, String(body.dataUrl));
      } else {
        // 随机/生成：本地 SVG 头像
        const name = loaded.config.image.nickname || '她';
        const colors = ['#b4633a', '#6b8f71', '#7b6d8d', '#c28b5c', '#5f7f9d'];
        const color = colors[Math.floor(seededRng(pid, Date.now())() * colors.length)]!;
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${color}"/><stop offset="1" stop-color="#f4e6d8"/></linearGradient></defs><rect width="256" height="256" rx="128" fill="url(#g)"/><text x="128" y="160" font-size="110" text-anchor="middle" fill="#fff" font-family="sans-serif">${name.slice(0, 1)}</text></svg>`;
        const dir = path.join(envConfig.repoRoot, 'data', 'assets', pid);
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `avatar-${Date.now()}.svg`);
        fs.writeFileSync(file, svg, 'utf8');
        url = `/api/console/assets/${pid}/${path.basename(file)}`;
      }
      const history = [url, ...(loaded.config.image.avatarHistory ?? [])]
        .filter((v, i, a) => a.indexOf(v) === i)
        .slice(0, 20);
      manager.updateConfig(
        pid,
        { image: { avatarUrl: url, avatarHistory: history } },
        Date.now(),
        '更换头像',
      );
      return { ok: true, url, avatarHistory: history };
    } catch (err) {
      return fail(reply, 400, (err as Error).message);
    }
  });

  app.get('/api/console/assets/:personaId/:file', async (request, reply) => {
    const { personaId, file } = request.params as { personaId: string; file: string };
    if (!/^[\w.-]+$/u.test(personaId) || !/^[\w.-]+$/u.test(file)) return fail(reply, 400, 'bad_path');
    const full = path.join(envConfig.repoRoot, 'data', 'assets', personaId, file);
    if (!fs.existsSync(full)) return fail(reply, 404, 'not_found');
    const ext = path.extname(file).toLowerCase();
    const type =
      ext === '.svg'
        ? 'image/svg+xml'
        : ext === '.png'
          ? 'image/png'
          : ext === '.jpg' || ext === '.jpeg'
            ? 'image/jpeg'
            : 'application/octet-stream';
    return reply.type(type).send(fs.readFileSync(full));
  });

  // ---------- 模型 ----------

  app.post('/api/console/model/test', async (request, _reply) => {
    const body = (request.body ?? {}) as any;
    return testModelConnection({
      provider: body.provider,
      baseUrl: body.baseUrl,
      model: body.model,
      apiKey: body.apiKey,
      apiKeyEnv: body.apiKeyEnv,
      timeoutMs: body.timeoutMs,
    });
  });

  // ---------- 首页状态 / 逐次调用明细 ----------

  app.get('/api/console/home', async (request, reply) => {
    const manager = need(reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const runtime = manager.runtimeFor(pid);
    const loaded = manager.getLoadedConfig(pid);
    const state = runtime.getState(Date.now());
    const latest = manager.sqlite
      .prepare(
        "SELECT bubbles_json FROM messages WHERE persona_id = ? AND role = 'assistant' AND meta_json NOT LIKE '%\"noReply\":true%' ORDER BY sent_at DESC, rowid DESC LIMIT 1",
      )
      .get(pid) as { bubbles_json: string } | undefined;
    const schedule = runtime.loadSchedule(dayKey(Date.now()));
    return {
      persona: state.persona,
      relation: state.relation,
      stage: state.relation.stage,
      stageName: state.relation.stageName,
      avatarUrl: loaded.config.image.avatarUrl,
      deviationCount: loaded.deviations.length,
      tooManyDeviations: loaded.deviations.length > 10,
      onboardingCompleted: loaded.config.onboarding.completed,
      latestLine: latest ? (JSON.parse(latest.bubbles_json) as string[]).join(' ') : '',
      todaySchedule: schedule,
      model: loaded.config.model,
      platform: state.platform,
      identities: manager.listIdentities(),
      activeId: manager.getActiveId(),
    };
  });

  app.get('/api/console/model/calls', async (request, reply) => {
    const manager = need(reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const rows = manager.sqlite
      .prepare(
        `SELECT id, ts, layer, model, prompt_tokens, completion_tokens, cost_cny, latency_ms, ok
         FROM llm_calls WHERE persona_id = ? OR persona_id IS NULL ORDER BY ts DESC LIMIT 50`,
      )
      .all(pid) as Record<string, unknown>[];
    return {
      items: rows.map((r) => ({
        id: r.id,
        ts: Number(r.ts),
        layer: String(r.layer),
        model: String(r.model),
        promptTokens: Number(r.prompt_tokens),
        completionTokens: Number(r.completion_tokens),
        costCny: Number(r.cost_cny),
        latencyMs: Number(r.latency_ms),
        ok: Number(r.ok) === 1,
      })),
    };
  });

  // 供其他模块复用
  app.decorate('consoleHelpers', { need, pidOf });
}

function pathValue(obj: any, p: string): unknown {
  let cur = obj;
  for (const key of p.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = cur[key];
  }
  return cur;
}

export { fail, pidOf, persistEnvKey, testModelConnection };
