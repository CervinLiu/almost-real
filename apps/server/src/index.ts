import { config } from './config';
import { openDb } from './db/client';
import { seedDatabase } from './db/seed';
import { buildApp } from './app';
import { logJson } from './logger';
import { CompositeAdapter } from './adapters/composite';
import { TelegramAdapter } from './adapters/telegram';
import { WechatILinkAdapter } from './adapters/wechat';
import type { Adapter } from './adapters/types';
import { IdentityManager } from './console/identityManager';
import { tickIncubations } from './console/v4Service';

async function main(): Promise<void> {
  const db = openDb(config.databasePath);
  seedDatabase(db, Date.now());
  const composite = new CompositeAdapter();

  // eslint-disable-next-line prefer-const
  let manager!: IdentityManager;
  const onIncoming = (text: string): void => {
    try {
      manager.runtimeFor().sendUserMessage(text, Date.now());
    } catch (err) {
      logJson('warn', 'incoming_text_failed', { message: (err as Error).message });
    }
  };

  const externalAdapters: Adapter[] = [];
  if (config.telegram.token && config.telegram.chatId) {
    externalAdapters.push(new TelegramAdapter(config.telegram, onIncoming));
  }
  if (config.wechat.baseUrl && config.wechat.token) {
    externalAdapters.push(new WechatILinkAdapter(config.wechat, onIncoming));
  }
  for (const adapter of externalAdapters) composite.add(adapter);

  manager = new IdentityManager(db, {
    adapterFactory: (personaId) =>
      externalAdapters.length > 0 && (personaId === manager.getActiveId() || personaId === 'linwan')
        ? composite
        : null,
  });
  const runtime = manager.runtimeFor();
  const activeCfg = runtime.loadedConfig().config;
  const authCount = manager.sqlite.prepare('SELECT COUNT(*) AS c FROM auth_users').get() as { c: number };
  if (Number(authCount.c) === 0) {
    logJson('info', 'setup_token', {
      note: '首次登录：本机直连可直接创建；远程/反代请在登录页填写此一次性口令，或设置 SETUP_TOKEN 环境变量',
      setupToken: config.auth.setupToken,
    });
  }

  const app = await buildApp(runtime, {
    logger: true,
    manager,
    authRequired: config.auth.required,
    debugRoutes: config.debugRoutes,
  });
  await app.listen({ host: config.host, port: config.port });
  logJson('info', 'server_started', {
    host: config.host,
    port: config.port,
    url: `http://${config.host}:${config.port}`,
    provider: activeCfg.model.provider,
    model: activeCfg.model.model,
    persona: runtime.personaId,
    identities: manager.listIdentities().length,
  });

  for (const adapter of externalAdapters) {
    try {
      await adapter.start?.();
      logJson('info', 'adapter_started', { adapter: adapter.name });
    } catch (err) {
      logJson('error', 'adapter_start_failed', { adapter: adapter.name, message: (err as Error).message });
    }
  }

  let tickRunning = false;
  const tickAll = async (): Promise<void> => {
    if (tickRunning) return;
    tickRunning = true;
    try {
      const now = Date.now();
      tickIncubations(db.sqlite, now, manager, 64 * 1024 * 1024);
      for (const identity of manager.listIdentities()) {
        try {
          await manager.runtimeFor(identity.id).tick(now);
        } catch (err) {
          logJson('error', 'tick_failed', { persona: identity.id, message: (err as Error).message });
        }
      }
    } finally {
      tickRunning = false;
    }
  };
  const dispatchAll = async (): Promise<void> => {
    const now = Date.now();
    for (const identity of manager.listIdentities()) {
      try {
        await manager.runtimeFor(identity.id).dispatchDue(now);
      } catch (err) {
        logJson('error', 'dispatch_failed', { persona: identity.id, message: (err as Error).message });
      }
    }
  };

  const tickTimer = setInterval(() => void tickAll(), 5_000);
  const dispatchTimer = setInterval(() => void dispatchAll(), 1000);

  await tickAll().catch((err) =>
    logJson('error', 'initial_tick_failed', { message: (err as Error).message }),
  );

  const shutdown = async (): Promise<void> => {
    clearInterval(tickTimer);
    clearInterval(dispatchTimer);
    for (const adapter of externalAdapters) await adapter.stop?.();
    await app.close().catch(() => undefined);
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  logJson('error', 'startup_failed', { message: (err as Error).message });
  process.exit(1);
});
