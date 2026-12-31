import type { FastifyInstance } from 'fastify';
import { HABITAT_CATALOG, type HabitatMode } from '@almost-real/shared';
import type { IdentityManager } from '../console/identityManager';
import {
  defaultCapabilitiesFor,
  getBinding,
  guardOutgoing,
  kickPlatform,
  listBindings,
  listPlatformEvents,
  markBindingStatus,
  recordPlatformEvent,
  recordSend,
  upsertBinding,
} from '../console/platform';
import { loadWorkshop, runWorkshop, type WorkshopFile } from '../console/workshop';
import { exportPersonaPack, parsePersonaPack } from '../console/pack';
import { loadPersonaCard } from '../db/seed';
import { fail, pidOf } from './console';
import { legacyCreateEnabled } from '../config';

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

export function registerConsoleRoutes3(app: FastifyInstance, getManager: () => IdentityManager | null): void {
  // ---------- 栖息地 / 平台 ----------

  app.get('/api/console/platforms', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const bindings = listBindings(manager.sqlite, pid);
    const cfg = manager.getLoadedConfig(pid).config;
    return {
      primaryPlatform: cfg.platform.primaryPlatform,
      bindings,
      events: listPlatformEvents(manager.sqlite, pid),
      catalog: HABITAT_CATALOG.map((c) => ({
        ...c,
        capabilities: defaultCapabilitiesFor(c.platform),
        officialMode: { exposure: c.exposure, risk: c.risk },
        unofficialMode: { exposure: 0.12, risk: 0.85 },
        warmupDays: 14,
      })),
    };
  });

  app.post('/api/console/platforms', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const body = (request.body ?? {}) as any;
    const platform = String(body.platform ?? '');
    if (!HABITAT_CATALOG.some((c) => c.platform === platform)) return fail(reply, 400, 'unknown_platform');
    try {
      const existing = getBinding(manager.sqlite, pid, platform);
      const mode = (body.mode ?? existing?.mode ?? 'official') as HabitatMode;
      const status =
        platform === 'local' || platform === 'pwa'
          ? 'connected'
          : body.forceConnected
            ? (existing?.status ?? 'unverified')
            : (body.status ?? existing?.status ?? 'unverified');
      const binding = upsertBinding(
        manager.sqlite,
        pid,
        {
          platform,
          mode,
          capabilities: body.capabilities,
          config: body.config,
          acknowledgements: body.acknowledgements,
          status,
        },
        Date.now(),
      );
      recordPlatformEvent(manager.sqlite, pid, platform, 'saved', `mode=${mode}`, Date.now());
      return { ok: true, binding };
    } catch (err) {
      return fail(reply, 400, (err as Error).message);
    }
  });

  app.post('/api/console/platforms/:platform/test', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const { platform } = request.params as { platform: string };
    const body = (request.body ?? {}) as any;
    const existing = getBinding(manager.sqlite, pid, platform);
    if (!existing) return fail(reply, 404, 'binding_not_found');
    const now = Date.now();
    if (platform === 'local' || platform === 'pwa') {
      const binding = markBindingStatus(manager.sqlite, pid, platform, 'connected', 'local', now);
      return { ok: true, binding, note: '本地栖息地无需外部连接' };
    }
    if (platform === 'telegram') {
      const token = String(body.token ?? (existing as any).config?.token ?? '');
      if (!token) {
        const binding = markBindingStatus(manager.sqlite, pid, platform, 'unverified', 'missing_token', now);
        return { ok: false, binding, error: 'missing_token' };
      }
      try {
        const res = await fetch(`https://api.telegram.org/bot${token}/getMe`, {
          signal: AbortSignal.timeout(8000),
        });
        const data = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string };
        if (res.ok && data.ok) {
          const binding = upsertBinding(
            manager.sqlite,
            pid,
            { platform, config: { ...(existing as any).config, token } },
            now,
          );
          const connected = markBindingStatus(
            manager.sqlite,
            pid,
            platform,
            'connected',
            'telegram getMe ok',
            now,
          );
          return { ok: true, binding: connected ?? binding };
        }
        const binding = markBindingStatus(
          manager.sqlite,
          pid,
          platform,
          'unverified',
          data.description ?? `http_${res.status}`,
          now,
        );
        return { ok: false, binding, error: data.description ?? `http_${res.status}` };
      } catch (err) {
        const binding = markBindingStatus(
          manager.sqlite,
          pid,
          platform,
          'error',
          (err as Error).message,
          now,
        );
        return { ok: false, binding, error: (err as Error).message };
      }
    }
    // 微信 iLink 等私有协议：必须用真实账号扫码验证，这里绝不伪造 connected
    const reason =
      platform === 'wechat-ilink'
        ? '需真实 iLink 扫码与 getupdates 回执才能验证；当前保持 unverified'
        : '该平台适配器尚未做真实连接测试；当前保持 unverified';
    const binding = markBindingStatus(manager.sqlite, pid, platform, 'unverified', reason, now);
    return { ok: false, binding, error: 'unverified', note: reason };
  });

  app.post('/api/console/platforms/:platform/send-test', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const { platform } = request.params as { platform: string };
    const body = (request.body ?? {}) as any;
    const text = String(body.text ?? '测试');
    const now = Date.now();
    const guard = guardOutgoing(manager.sqlite, pid, platform, text, now);
    if (guard.allowed) recordSend(manager.sqlite, pid, platform, text, now);
    else recordPlatformEvent(manager.sqlite, pid, platform, 'blocked', guard.reason ?? 'blocked', now);
    return { allowed: guard.allowed, reason: guard.reason ?? null, warmup: guard.warmup };
  });

  app.post('/api/console/platforms/:platform/degrade', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const { platform } = request.params as { platform: string };
    const body = (request.body ?? {}) as any;
    const binding = markBindingStatus(
      manager.sqlite,
      pid,
      platform,
      'degraded',
      String(body.reason ?? 'disconnected'),
      Date.now(),
    );
    if (!binding) return fail(reply, 404, 'binding_not_found');
    manager.refreshRuntime(pid);
    return {
      ok: true,
      binding,
      note: '连接断开：状态降级；引擎按能力矩阵退回可用能力层，不会假装仍有平台能力；恢复后重新 test 会回到 connected',
    };
  });

  app.post('/api/console/platforms/:platform/kick', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const { platform } = request.params as { platform: string };
    const body = (request.body ?? {}) as any;
    const binding = kickPlatform(manager.sqlite, pid, platform, String(body.reason ?? 'kicked'), Date.now());
    if (!binding) return fail(reply, 404, 'binding_not_found');
    return { ok: true, binding, note: '已停止发送并告警；不会自动重试，需手动重新连接' };
  });

  app.post('/api/console/platforms/primary', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const body = (request.body ?? {}) as any;
    const platform = String(body.platform ?? 'local');
    const binding =
      platform === 'local'
        ? getBinding(manager.sqlite, pid, 'local')
        : getBinding(manager.sqlite, pid, platform);
    const result = manager.updateConfig(
      pid,
      { platform: { primaryPlatform: platform } },
      Date.now(),
      `切换主栖息地：${platform}`,
    );
    manager.refreshRuntime(pid);
    const warning =
      platform !== 'local' && (!binding || binding.status !== 'connected')
        ? '该栖息地尚未 connected，引擎会退回本地能力，不会假装平台能力'
        : platform !== 'local'
          ? '她会在这里被平台标识；聊天质量再好也藏不住 bot/企业标识'
          : null;
    return { ok: true, primaryPlatform: platform, warning, config: result.loaded.config };
  });

  app.post('/api/console/platforms/migrate', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const body = (request.body ?? {}) as any;
    const platform = String(body.platform ?? 'local');
    const binding =
      platform === 'local'
        ? getBinding(manager.sqlite, pid, 'local')
        : getBinding(manager.sqlite, pid, platform);
    if (!binding || (platform !== 'local' && platform !== 'pwa' && binding.status !== 'connected')) {
      return fail(reply, 400, 'target_platform_not_connected');
    }
    const relationBefore = manager.sqlite
      .prepare("SELECT stage, xp FROM relations WHERE persona_id = ? AND user_id = 'me'")
      .get(pid) as { stage: number; xp: number } | undefined;
    const memBefore = Number(
      (
        manager.sqlite.prepare('SELECT COUNT(*) AS c FROM topic_shards WHERE persona_id = ?').get(pid) as {
          c: number;
        }
      ).c,
    );
    manager.updateConfig(pid, { platform: { primaryPlatform: platform } }, Date.now(), `迁移到 ${platform}`);
    recordPlatformEvent(manager.sqlite, pid, platform, 'migrated', platform, Date.now());
    manager.refreshRuntime(pid);
    const relationAfter = manager.sqlite
      .prepare("SELECT stage, xp FROM relations WHERE persona_id = ? AND user_id = 'me'")
      .get(pid) as { stage: number; xp: number } | undefined;
    const memAfter = Number(
      (
        manager.sqlite.prepare('SELECT COUNT(*) AS c FROM topic_shards WHERE persona_id = ?').get(pid) as {
          c: number;
        }
      ).c,
    );
    return {
      ok: true,
      platform,
      relationPreserved: JSON.stringify(relationBefore) === JSON.stringify(relationAfter),
      memoryPreserved: memBefore === memAfter,
      stage: relationAfter?.stage ?? 0,
      memoryShards: memAfter,
      note: '迁移只切换主栖息地；关系、阶段、记忆与本地人格包保留',
    };
  });

  app.get('/api/console/platforms/events', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    return { events: listPlatformEvents(manager.sqlite, pid) };
  });

  // ---------- 人格工坊 ----------

  app.post('/api/workshop/run', async (request, reply) => {
    const body = (request.body ?? {}) as any;
    const files = Array.isArray(body.files) ? (body.files as WorkshopFile[]) : [];
    if (files.length === 0) return fail(reply, 400, 'files_required');
    try {
      const result = runWorkshop({ name: body.name, files }, Date.now());
      return {
        ok: true,
        packId: result.packId,
        name: result.name,
        styleBankSize: result.styleBank.length,
        preview: result.preview,
        similarity: result.similarity,
        typical: result.typical,
        notes: result.notes,
        card: result.card,
        files: result.files,
      };
    } catch (err) {
      return fail(reply, 400, (err as Error).message);
    }
  });

  app.get('/api/workshop/:packId', async (request, reply) => {
    const result = loadWorkshop((request.params as { packId: string }).packId);
    if (!result) return fail(reply, 404, 'workshop_not_found');
    return { ok: true, ...result };
  });

  app.post('/api/workshop/:packId/apply', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    if (!legacyCreateEnabled()) return fail(reply, 410, 'legacy_creation_disabled');
    const { packId } = request.params as { packId: string };
    const ws = loadWorkshop(packId);
    if (!ws) return fail(reply, 404, 'workshop_not_found');
    const body = (request.body ?? {}) as any;
    const mode = body.mode === 'overwrite' ? 'overwrite' : 'new';
    const name = String(body.name ?? ws.name).trim() || ws.name;
    try {
      if (mode === 'overwrite') {
        const pid = body.personaId ? String(body.personaId) : (manager.getActiveId() ?? 'linwan');
        const oldCard = loadPersonaCard(manager.sqlite, pid);
        const newCard = { ...ws.card, id: pid, name };
        const now = Date.now();
        manager.sqlite
          .prepare('UPDATE personas SET name = ?, card_json = ? WHERE id = ?')
          .run(name, JSON.stringify(newCard), pid);
        manager.sqlite.prepare('DELETE FROM style_bank WHERE persona_id = ?').run(pid);
        const ins = manager.sqlite.prepare(
          'INSERT INTO style_bank (id, persona_id, stage, emotion, scene, text, length, has_emoji) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        );
        for (const b of ws.styleBank) {
          ins.run(
            `sb-${randomUUIDSafe()}`,
            pid,
            b.stage,
            b.emotion,
            b.scene,
            b.text,
            b.length,
            b.has_emoji ? 1 : 0,
          );
        }
        manager.updateConfig(
          pid,
          {
            image: { nickname: name },
            interests: {
              deep: ws.card.interests.deep.map((d) => ({ name: d, weight: 0.8, related: [] })),
              shallow: ws.card.interests.shallow,
            },
          },
          now,
          `人格工坊覆盖（备份旧配置：${oldCard.name}）`,
        );
        manager.refreshRuntime(pid);
        return {
          ok: true,
          mode,
          identity: manager.listIdentities().find((i) => i.id === pid),
          note: '覆盖前已自动保留配置版本，可回滚',
        };
      }
      const identity = manager.createIdentity({
        name,
        cardOverride: ws.card,
        styleBank: ws.styleBank,
        onboardingCompleted: true,
        activate: true,
      });
      return { ok: true, mode, identity };
    } catch (err) {
      return fail(reply, 400, (err as Error).message);
    }
  });

  // ---------- 人格包 ----------

  app.get('/api/console/packs/export', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const pid = pidOf(request as AnyRequest, manager);
    const buf = exportPersonaPack(manager, pid);
    reply
      .header('Content-Type', 'application/zip')
      .header('Content-Disposition', `attachment; filename="persona-${pid}.pack.zip"`)
      .header('Content-Length', String(buf.length));
    return reply.send(buf);
  });

  app.post('/api/console/packs/import', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const body = (request.body ?? {}) as any;
    if (body.apply && !legacyCreateEnabled()) return fail(reply, 410, 'legacy_creation_disabled');
    if (!body.dataBase64) return fail(reply, 400, 'data_required');
    try {
      const parsed = parsePersonaPack(Buffer.from(String(body.dataBase64), 'base64'));
      const preview = {
        name: parsed.card.name,
        age: parsed.card.age,
        city: parsed.card.city,
        job: parsed.card.job,
        styleBankSize: parsed.styleBank.length,
        files: parsed.files,
        configVersion: parsed.config.version ?? null,
      };
      if (!body.apply) return { ok: true, preview, applied: false };
      const identity = manager.createIdentity({
        name: String(body.name ?? parsed.card.name),
        cardOverride: parsed.card,
        configPatch: parsed.config,
        styleBank: parsed.styleBank,
        onboardingCompleted: true,
        activate: true,
      });
      return { ok: true, preview, applied: true, identity };
    } catch (err) {
      return fail(reply, 400, (err as Error).message);
    }
  });
}

let counter = 0;
function randomUUIDSafe(): string {
  counter += 1;
  return `${Date.now().toString(36)}-${counter}`;
}
