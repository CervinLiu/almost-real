import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import {
  AdminDistillSchema,
  ChatSendSchema,
  DebugOocSchema,
  DebugReplaySchema,
  DebugStageSchema,
  DebugTickSchema,
} from '@almost-real/shared';
import { config } from './config';
import type { Stage } from '@almost-real/shared';
import type { Runtime } from './engine/runtime';
import { logJson } from './logger';
import { runDistill } from './distill/pipeline';
import { listInterestsForDebug } from './routes/debug';
import type { IdentityManager } from './console/identityManager';
import { registerConsoleRoutes } from './routes/console';
import { registerConsoleRoutes2 } from './routes/console2';
import { registerConsoleRoutes3 } from './routes/console3';
import { registerV4Routes } from './routes/v4';
import { registerV5Routes } from './routes/v5';
import { incubationBlocked } from './console/v4Service';
import { parseCookies, registerAuthRoutes, SESSION_COOKIE, sessionUser } from './auth';

export interface BuildAppOptions {
  logger?: boolean;
  manager?: IdentityManager;
  authRequired?: boolean;
  debugRoutes?: boolean;
}

function sendSse(reply: any, event: string, data: unknown): void {
  reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export async function buildApp(runtime: Runtime, options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: 12 * 1024 * 1024 });
  const manager = options.manager ?? null;
  const authRequired = options.authRequired === true;
  const debugEnabled =
    options.debugRoutes ?? (process.env.NODE_ENV !== 'production' || process.env.DEBUG_ROUTES === '1');
  registerAuthRoutes(app, () => manager?.sqlite ?? null);
  if (!debugEnabled) {
    app.addHook('onRequest', async (request, reply) => {
      if (request.url.startsWith('/api/debug/')) return reply.status(404).send({ error: 'not_found' });
    });
  }
  if (authRequired) {
    app.addHook('onRequest', async (request, reply) => {
      const url = request.url.split('?')[0] ?? '/';
      if (
        url === '/login' ||
        url === '/about' ||
        url.startsWith('/api/auth/') ||
        url === '/health' ||
        url.startsWith('/assets/') ||
        url === '/manifest.webmanifest' ||
        url === '/sw.js' ||
        url.startsWith('/favicon') ||
        url.startsWith('/icons/')
      ) {
        return;
      }
      const sqlite = manager?.sqlite;
      if (!sqlite) return reply.status(503).send({ error: 'auth_unavailable' });
      const user = sessionUser(sqlite, parseCookies(request.headers.cookie)[SESSION_COOKIE]);
      if (user) return;
      if (url.startsWith('/api/')) return reply.status(401).send({ error: 'unauthorized' });
      if (request.method === 'GET') return reply.code(302).header('location', '/login').send();
      return reply.status(401).send({ error: 'unauthorized' });
    });
  }
  const resolveRuntime = (request: any): Runtime => {
    if (!manager) return runtime;
    const bodyPid =
      request?.body && typeof request.body === 'object' ? (request.body as any).personaId : undefined;
    const queryPid =
      request?.query && typeof request.query === 'object' ? (request.query as any).personaId : undefined;
    return manager.runtimeFor(String(bodyPid || queryPid || manager.getActiveId() || runtime.personaId));
  };

  app.addHook('onResponse', async (request, reply) => {
    if (!request.url.startsWith('/api/chat/stream')) {
      logJson('info', 'http', {
        method: request.method,
        url: request.url.split('?')[0],
        status: reply.statusCode,
        ms: Math.round(reply.elapsedTime),
      });
    }
  });
  app.setErrorHandler((err, _request, reply) => {
    logJson('error', 'request_error', { message: (err as Error).message, code: (err as any).code });
    reply.status(500).send({ error: 'internal_error' });
  });

  app.get('/health', async (request) => {
    const rt = resolveRuntime(request);
    const loaded = rt.loadedConfig();
    return {
      ok: true,
      version: '4.2.0',
      provider: loaded.config.model.provider === 'mock' ? rt.llm.providerName : rt.llm.providerName,
      model: loaded.config.model.model || rt.llm.model,
      providerSetting: loaded.config.model.provider,
      personaId: rt.personaId,
      platform: rt.capabilityInfo().platform,
      costCapReached: rt.llm.costCapReached(),
      dailyCostCapCny: loaded.config.model.dailyCostCapCny,
    };
  });

  app.get('/home', async (_request, reply) => reply.code(302).header('location', '/').send());

  app.post('/api/chat/send', async (request, reply) => {
    const parsed = ChatSendSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'invalid_body' });
    const rt = resolveRuntime(request);
    const lock = incubationBlocked(rt.sqlite, rt.personaId);
    if (lock.blocked) {
      return reply
        .status(409)
        .send({ error: 'incubation_in_progress', jobId: lock.jobId, status: lock.status });
    }
    const result = rt.sendUserMessage(parsed.data.text, Date.now());
    return { accepted: result.accepted, scheduled_at: result.scheduled_at, message_id: result.messageId };
  });

  app.get('/api/chat/stream', async (request, reply) => {
    const rt = resolveRuntime(request);
    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    sendSse(reply, 'state', rt.getState(Date.now()));
    const unsubscribe = rt.subscribe((event) => {
      try {
        reply.raw.write(`event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`);
      } catch {
        // 连接已断开
      }
    });
    const heartbeat = setInterval(() => {
      try {
        reply.raw.write(': ping\n\n');
      } catch {
        // ignore
      }
    }, 15000);
    request.raw.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  app.get('/api/state', async (request) => resolveRuntime(request).getState(Date.now()));

  app.post('/api/debug/tick', async (request, reply) => {
    const parsed = DebugTickSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'invalid_body' });
    const rt = resolveRuntime(request);
    const now = parsed.data.now ?? Date.now();
    if (now > Date.now() + 5 * 60 * 1000) return reply.status(400).send({ error: 'future_time_rejected' });
    const summary = await rt.tick(now);
    return summary;
  });

  app.get('/api/debug/ooc', async (request) => {
    const rt = resolveRuntime(request);
    const q = request.query as { limit?: string };
    const limit = Math.min(200, Math.max(1, Number.parseInt(q.limit ?? '50', 10) || 50));
    const rows = rt.sqlite
      .prepare(
        'SELECT id, message_id, category, note, created_at FROM ooc_logs ORDER BY created_at DESC LIMIT ?',
      )
      .all(limit) as Record<string, unknown>[];
    return {
      items: rows.map((r) => ({
        id: r.id,
        messageId: r.message_id,
        category: r.category,
        note: r.note,
        createdAt: r.created_at,
      })),
    };
  });

  app.post('/api/debug/ooc', async (request, reply) => {
    const parsed = DebugOocSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'invalid_body' });
    const rt = resolveRuntime(request);
    const id = `ooc-${randomUUID()}`;
    rt.sqlite
      .prepare('INSERT INTO ooc_logs (id, message_id, category, note, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, parsed.data.message_id, parsed.data.category, parsed.data.note, Date.now());
    return { ok: true, id };
  });

  app.post('/api/debug/replay', async (request, reply) => {
    const parsed = DebugReplaySchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'invalid_body' });
    const rt = resolveRuntime(request);
    const result = await rt.replay(parsed.data.message_id, Date.now());
    if (!result) return reply.status(404).send({ error: 'message_not_found' });
    return result;
  });

  app.post('/api/debug/force-mood', async (request, _reply) => {
    const body = (request.body ?? {}) as any;
    const rt = resolveRuntime(request);
    const mood = rt.forceMood(body.mood ?? body ?? {});
    return { ok: true, mood };
  });

  app.post('/api/debug/simulate', async (request, _reply) => {
    const body = (request.body ?? {}) as any;
    const rt = resolveRuntime(request);
    const days = Number(body.days ?? 3);
    const now = body.now ? Number(body.now) : Date.now();
    const result = await rt.simulateDays(days, now);
    return { ok: true, ...result };
  });

  app.get('/api/debug/cost', async (request) => resolveRuntime(request).getCost(Date.now()));

  app.get('/api/debug/persona', async (request) => {
    const rt = resolveRuntime(request);
    const card = rt.card();
    const region = rt.region();
    const relation = rt.relation();
    const maskRows = rt.sqlite
      .prepare('SELECT mask_type, params_json FROM persona_masks WHERE persona_id = ?')
      .all(rt.personaId) as { mask_type: string; params_json: string }[];
    const styleCount = rt.sqlite
      .prepare('SELECT COUNT(*) AS c FROM style_bank WHERE persona_id = ?')
      .get(rt.personaId) as { c: number };
    const profileCount = rt.sqlite
      .prepare('SELECT COUNT(*) AS c FROM style_profiles WHERE persona_id = ?')
      .get(rt.personaId) as { c: number };
    return {
      card,
      region,
      relation,
      masks: Object.fromEntries(maskRows.map((m) => [m.mask_type, JSON.parse(m.params_json)])),
      styleBankCount: Number(styleCount.c),
      styleProfileCount: Number(profileCount.c),
      config: rt.loadedConfig().config,
      deviations: rt.loadedConfig().deviations,
    };
  });

  app.get('/api/debug/interests', async (request) => listInterestsForDebug(resolveRuntime(request)));

  app.post('/api/debug/stage', async (request, reply) => {
    const parsed = DebugStageSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'invalid_body' });
    const rt = resolveRuntime(request);
    const relation = rt.forceStage(parsed.data.stage as Stage, Date.now());
    return { ok: true, stage: relation.stage, xp: relation.xp, gates: relation.gates };
  });

  app.post('/api/admin/distill', async (request, reply) => {
    const parsed = AdminDistillSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'invalid_body' });
    const rt = resolveRuntime(request);
    try {
      const result = await runDistill({
        input: parsed.data.input,
        me: parsed.data.me,
        her: parsed.data.her,
        out: parsed.data.out,
        format: parsed.data.format,
        dateRanges: parsed.data.dateRanges,
        db: rt.sqlite,
        personaId: rt.personaId,
      });
      return { ok: true, report: result.report, outputs: parsed.data.out };
    } catch (err) {
      logJson('error', 'distill_failed', { message: (err as Error).message });
      return reply.status(500).send({ error: 'distill_failed', message: (err as Error).message });
    }
  });

  app.get('/api/posts', async (request) => {
    const rt = resolveRuntime(request);
    const rows = rt.sqlite
      .prepare(
        'SELECT id, ts, text, image_url FROM posts WHERE persona_id = ? AND ts <= ? ORDER BY ts DESC LIMIT 50',
      )
      .all(rt.personaId, Date.now()) as Record<string, unknown>[];
    return {
      items: rows.map((r) => ({ id: r.id, ts: r.ts, text: r.text, imageUrl: r.image_url })),
    };
  });

  // v3.5 控制台路由
  registerConsoleRoutes(app, () => manager);
  registerConsoleRoutes2(app, () => manager);
  registerConsoleRoutes3(app, () => manager);
  registerV4Routes(app, () => manager);
  registerV5Routes(app, () => manager);

  const webDist = path.join(config.repoRoot, 'apps', 'web', 'dist');
  const indexHtml = path.join(webDist, 'index.html');
  if (fs.existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist, prefix: '/' });
    app.get('/', async (_request, reply) => {
      if (!fs.existsSync(indexHtml)) return reply.status(404).send({ error: 'web_not_built' });
      return reply.type('text/html; charset=utf-8').send(fs.readFileSync(indexHtml, 'utf8'));
    });
    app.get('/debug', async (_request, reply) => {
      if (!fs.existsSync(indexHtml)) return reply.status(404).send({ error: 'web_not_built' });
      return reply.type('text/html; charset=utf-8').send(fs.readFileSync(indexHtml, 'utf8'));
    });
    app.get('/login', async (_request, reply) => {
      if (!fs.existsSync(indexHtml)) return reply.status(404).send({ error: 'web_not_built' });
      return reply.type('text/html; charset=utf-8').send(fs.readFileSync(indexHtml, 'utf8'));
    });
    app.get('/about', async (_request, reply) => {
      if (!fs.existsSync(indexHtml)) return reply.status(404).send({ error: 'web_not_built' });
      return reply.type('text/html; charset=utf-8').send(fs.readFileSync(indexHtml, 'utf8'));
    });
    app.setNotFoundHandler((request, reply) => {
      if (
        request.method === 'GET' &&
        !request.url.startsWith('/api/') &&
        !request.url.startsWith('/health')
      ) {
        if (fs.existsSync(indexHtml)) {
          return reply.type('text/html; charset=utf-8').send(fs.readFileSync(indexHtml, 'utf8'));
        }
      }
      return reply.status(404).send({ error: 'not_found' });
    });
  } else {
    app.get('/', async (_request, reply) => {
      return reply
        .type('text/html; charset=utf-8')
        .send(
          '<!doctype html><meta charset="utf-8"><body style="font-family:serif;padding:24px"><h1>Almost Real</h1><p>前端尚未构建。开发时运行 <code>pnpm dev</code> 打开 Vite 地址；或执行 <code>pnpm build</code> 后刷新。</p><p>她不是人。别用她替代真实关系。</p><p><a href="/health">/health</a></p></body>',
        );
    });
    app.get('/login', async (_request, reply) => {
      return reply
        .type('text/html; charset=utf-8')
        .send(
          '<!doctype html><meta charset="utf-8"><title>Almost Real</title><body style="font-family:serif;max-width:420px;margin:80px auto"><h1>Almost Real</h1><p>她不是人。别用她替代真实关系。</p><form method="post" action="/api/auth/login" enctype="application/json"><input name="name" placeholder="姓名"><input name="password" type="password" placeholder="密码"><button>进入</button></form></body>',
        );
    });
  }

  return app;
}
