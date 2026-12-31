import type { FastifyInstance } from 'fastify';
import type { IdentityManager } from '../console/identityManager';
import {
  V4Error,
  cancelIncubation,
  clearKnowledge,
  createV4Identity,
  jobView,
  latestJob,
  listKnowledge,
  pauseIncubation,
  resumeIncubation,
  selfModelFor,
  sourceOptions,
  tickIncubations,
  v4Home,
} from '../console/v4Service';
import { fail } from './console';
import { loadConfig } from '../console/config';
import { appendUpload, createUpload, uploadInfo } from '../console/v4Store';

function needManager(getManager: () => IdentityManager | null, reply: any): IdentityManager | null {
  const manager = getManager();
  if (!manager) fail(reply, 503, 'console_unavailable');
  return manager;
}

export function registerV4Routes(app: FastifyInstance, getManager: () => IdentityManager | null): void {
  app.get('/api/v4/home', async (_request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    return v4Home(manager);
  });

  app.get('/api/v4/options', async () => sourceOptions());

  app.post('/api/v4/identities', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const body = (request.body ?? {}) as any;
    try {
      const created = createV4Identity(manager, body, Date.now());
      return reply.status(202).send({ ok: true, ...created });
    } catch (err) {
      if (err instanceof V4Error) return reply.status(err.status).send({ error: err.message });
      return fail(reply, 400, (err as Error).message);
    }
  });

  app.post('/api/v4/uploads', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const body = (request.body ?? {}) as { filename?: string };
    return {
      ok: true,
      upload: createUpload(manager.sqlite, String(body.filename ?? 'upload.bin'), Date.now()),
      maxChunkBytes: 6 * 1024 * 1024,
    };
  });

  app.post('/api/v4/uploads/:id/chunk', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { dataBase64?: string };
    if (!body.dataBase64) return fail(reply, 400, 'data_required');
    const size = Buffer.from(body.dataBase64, 'base64').length;
    if (size > 8 * 1024 * 1024) return fail(reply, 413, 'chunk_too_large');
    const res = appendUpload(manager.sqlite, id, body.dataBase64);
    if (!res.ok) return fail(reply, 404, res.error ?? 'upload_not_found');
    return { ok: true, size: res.size };
  });

  app.post('/api/v4/uploads/:id/finish', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { id } = request.params as { id: string };
    const info = uploadInfo(manager.sqlite, id);
    if (!info) return fail(reply, 404, 'upload_not_found');
    return { ok: true, uploadId: id, filename: info.filename, size: info.size };
  });

  app.get('/api/v4/incubation/:id', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { id } = request.params as { id: string };
    const job = manager.sqlite.prepare('SELECT * FROM incubation_jobs WHERE id = ?').get(id) as
      Record<string, unknown> | undefined;
    if (!job) return fail(reply, 404, 'incubation_not_found');
    if (job.status === 'running') tickIncubations(manager.sqlite, Date.now(), manager);
    const view = jobView(manager.sqlite, id);
    const personaId = String(job.persona_id);
    const loaded = loadConfig(manager.sqlite, personaId);
    return {
      ...view,
      selfModel: selfModelFor(manager.sqlite, personaId),
      identity: manager.listIdentities().find((i) => i.id === personaId) ?? null,
      source: loaded.config.v4?.source ?? null,
      firstMessage:
        (
          manager.sqlite
            .prepare(
              'SELECT bubbles_json FROM messages WHERE persona_id = ? AND meta_json LIKE \'%"incubationFirst":true%\' LIMIT 1',
            )
            .get(personaId) as { bubbles_json: string } | undefined
        )?.bubbles_json ?? null,
    };
  });

  for (const action of ['pause', 'resume', 'cancel'] as const) {
    app.post(`/api/v4/incubation/:id/${action}`, async (request, reply) => {
      const manager = needManager(getManager, reply);
      if (!manager) return;
      const { id } = request.params as { id: string };
      const job = manager.sqlite.prepare('SELECT persona_id FROM incubation_jobs WHERE id = ?').get(id) as
        { persona_id: string } | undefined;
      if (!job) return fail(reply, 404, 'incubation_not_found');
      const fn =
        action === 'pause' ? pauseIncubation : action === 'resume' ? resumeIncubation : cancelIncubation;
      const view = fn(manager.sqlite, job.persona_id, Date.now());
      return { ok: true, job: view };
    });
  }

  app.post('/api/debug/incubation/tick', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const body = (request.body ?? {}) as { now?: number };
    const now = body.now ? Number(body.now) : Date.now();
    if (now > Date.now() + 5 * 60 * 1000) return fail(reply, 400, 'future_time_rejected');
    const result = tickIncubations(manager.sqlite, now, manager);
    return { ok: true, ...result };
  });

  app.get('/api/v4/knowledge/:personaId', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { personaId } = request.params as { personaId: string };
    const loaded = loadConfig(manager.sqlite, personaId);
    return {
      items: listKnowledge(manager.sqlite, personaId),
      permissions: loaded.config.v4?.source.permissions ?? {},
      coverage: loaded.config.v4?.source.knowledgeCoverage ?? 'none',
      parseNotes: loaded.config.v4?.source.parseNotes ?? [],
    };
  });

  app.delete('/api/v4/knowledge/:personaId', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { personaId } = request.params as { personaId: string };
    const removed = clearKnowledge(manager.sqlite, personaId);
    return { ok: true, removed };
  });

  app.get('/api/mind/:personaId', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { personaId } = request.params as { personaId: string };
    try {
      const runtime = manager.runtimeFor(personaId);
      return runtime.mindSnapshot(Date.now());
    } catch (err) {
      return fail(reply, 404, (err as Error).message);
    }
  });

  app.post('/api/mind/:personaId/pause', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { personaId } = request.params as { personaId: string };
    manager.sqlite
      .prepare(
        "INSERT INTO app_settings (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value = '1'",
      )
      .run(`paused:${personaId}`);
    manager.sqlite
      .prepare(
        'INSERT INTO mind_interventions (id, persona_id, kind, detail_json, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(`mi-${Date.now()}`, personaId, 'pause', '{}', Date.now());
    return { ok: true, paused: true };
  });

  app.post('/api/mind/:personaId/resume', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { personaId } = request.params as { personaId: string };
    manager.sqlite.prepare('DELETE FROM app_settings WHERE key = ?').run(`paused:${personaId}`);
    manager.sqlite
      .prepare(
        'INSERT INTO mind_interventions (id, persona_id, kind, detail_json, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(`mi-${Date.now()}`, personaId, 'resume', '{}', Date.now());
    return { ok: true, paused: false };
  });

  app.post('/api/mind/:personaId/force-no-reply', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { personaId } = request.params as { personaId: string };
    manager.sqlite
      .prepare(
        "INSERT INTO app_settings (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value = '1'",
      )
      .run(`force_no_reply:${personaId}`);
    manager.sqlite
      .prepare(
        'INSERT INTO mind_interventions (id, persona_id, kind, detail_json, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(`mi-${Date.now()}`, personaId, 'force_no_reply', '{}', Date.now());
    return { ok: true, note: '下一条消息将被强制不回；不回不显示正在输入' };
  });

  app.post('/api/mind/:personaId/inject', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { personaId } = request.params as { personaId: string };
    const body = (request.body ?? {}) as { text?: string };
    if (!body.text) return fail(reply, 400, 'text_required');
    const runtime = manager.runtimeFor(personaId);
    try {
      const result = runtime.sendUserMessage(String(body.text), Date.now());
      manager.sqlite
        .prepare(
          'INSERT INTO mind_interventions (id, persona_id, kind, detail_json, created_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(
          `mi-${Date.now()}`,
          personaId,
          'inject',
          JSON.stringify({ text: body.text, messageId: result.messageId }),
          Date.now(),
        );
      return { ok: true, messageId: result.messageId };
    } catch (err) {
      if ((err as Error).message === 'incubation_in_progress')
        return reply.status(409).send({ error: 'incubation_in_progress' });
      return fail(reply, 400, (err as Error).message);
    }
  });

  app.post('/api/mind/:personaId/rewrite', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { personaId } = request.params as { personaId: string };
    const body = (request.body ?? {}) as { messageId?: string; bubbles?: string[] };
    if (!body.messageId || !Array.isArray(body.bubbles))
      return fail(reply, 400, 'message_and_bubbles_required');
    const row = manager.sqlite
      .prepare("SELECT id FROM messages WHERE id = ? AND persona_id = ? AND role = 'assistant'")
      .get(body.messageId, personaId);
    if (!row) return fail(reply, 404, 'message_not_found');
    manager.sqlite
      .prepare(
        "UPDATE messages SET bubbles_json = ?, meta_json = json_set(meta_json, '$.rewritten', json('true')) WHERE id = ?",
      )
      .run(JSON.stringify(body.bubbles), body.messageId);
    manager.sqlite
      .prepare(
        "UPDATE deliveries SET bubbles_json = ? WHERE message_id = ? AND status IN ('pending','partial')",
      )
      .run(
        JSON.stringify(
          body.bubbles.map((text, index) => ({
            text,
            at: Date.now() + index * 1500,
            index,
            total: body.bubbles!.length,
          })),
        ),
        body.messageId,
      );
    manager.sqlite
      .prepare(
        'INSERT INTO mind_interventions (id, persona_id, kind, detail_json, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(
        `mi-${Date.now()}`,
        personaId,
        'rewrite',
        JSON.stringify({ messageId: body.messageId }),
        Date.now(),
      );
    return { ok: true };
  });

  app.post('/api/mind/:personaId/rollback', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { personaId } = request.params as { personaId: string };
    const body = (request.body ?? {}) as { messageId?: string };
    const row = manager.sqlite
      .prepare(
        "SELECT id FROM messages WHERE persona_id = ? AND role = 'assistant' AND (? IS NULL OR id = ?) ORDER BY rowid DESC LIMIT 1",
      )
      .get(personaId, body.messageId ?? null, body.messageId ?? null) as { id: string } | undefined;
    if (!row) return fail(reply, 404, 'message_not_found');
    manager.sqlite.prepare('DELETE FROM deliveries WHERE message_id = ?').run(row.id);
    manager.sqlite.prepare('DELETE FROM messages WHERE id = ?').run(row.id);
    manager.sqlite
      .prepare(
        'INSERT INTO mind_interventions (id, persona_id, kind, detail_json, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(`mi-${Date.now()}`, personaId, 'rollback', JSON.stringify({ messageId: row.id }), Date.now());
    return { ok: true, removedMessageId: row.id };
  });

  app.post('/api/debug/self-model/:personaId', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { personaId } = request.params as { personaId: string };
    const runtime = manager.runtimeFor(personaId);
    const result = await runtime.forceSelfModelUpdate(Date.now());
    return { ok: true, selfModel: result };
  });

  // 供调试/验收：读取当前孵化任务（按 persona）
  app.get('/api/v4/incubation-latest/:personaId', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { personaId } = request.params as { personaId: string };
    const job = latestJob(manager.sqlite, personaId);
    if (!job) return fail(reply, 404, 'incubation_not_found');
    return jobView(manager.sqlite, job.id);
  });
}
