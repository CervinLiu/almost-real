import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CompositeAdapter } from '../src/adapters/composite';
import { TelegramAdapter } from '../src/adapters/telegram';
import { WechatILinkAdapter } from '../src/adapters/wechat';
import type { Adapter, OutgoingBubble } from '../src/adapters/types';

const bubble: OutgoingBubble = {
  messageId: 'm1',
  index: 0,
  total: 1,
  text: '在忙',
  at: 1000,
  role: 'assistant',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('composite adapter', () => {
  it('broadcasts send/typing/read and survives failures', async () => {
    const calls: string[] = [];
    const ok: Adapter = {
      name: 'ok',
      send: (b) => {
        calls.push(`send:${b.text}`);
      },
      typing: () => {
        calls.push('typing');
      },
      markRead: () => {
        calls.push('read');
      },
      start: () => {
        calls.push('start');
      },
      stop: () => {
        calls.push('stop');
      },
    };
    const bad: Adapter = {
      name: 'bad',
      send: () => {
        throw new Error('boom');
      },
      typing: () => {
        throw new Error('boom');
      },
      markRead: () => {
        throw new Error('boom');
      },
      start: () => {
        throw new Error('boom');
      },
      stop: () => {
        throw new Error('boom');
      },
    };
    const composite = new CompositeAdapter();
    composite.add(ok);
    composite.add(bad);
    await composite.send(bubble);
    await composite.typing(true);
    await composite.markRead('m1', 1000);
    await composite.start();
    await composite.stop();
    expect(calls).toEqual(['send:在忙', 'typing', 'read', 'start', 'stop']);
  });

  it('engine modules never import concrete adapters', () => {
    const dirs = ['engine', 'state', 'persona', 'llm'];
    const offenders: string[] = [];
    for (const dir of dirs) {
      const full = path.join(process.cwd(), 'apps/server/src', dir);
      for (const file of fs.readdirSync(full)) {
        if (!file.endsWith('.ts')) continue;
        const content = fs.readFileSync(path.join(full, file), 'utf8');
        if (/from ['"].*adapters\/(telegram|wechat|local|composite)/u.test(content))
          offenders.push(`${dir}/${file}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('telegram adapter', () => {
  it('sends message and typing via Bot API; markRead is a no-op', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
      calls.push(`${String(url)} ${init?.method ?? 'GET'} ${String(init?.body ?? '')}`);
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
    });
    const adapter = new TelegramAdapter({ token: 'TOKEN', chatId: '42', pollMs: 1000 }, () => undefined);
    await adapter.send(bubble);
    await adapter.typing(true);
    await adapter.typing(false);
    await adapter.markRead('m1', 1);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('/botTOKEN/sendMessage');
    expect(calls[0]).toContain('"chat_id":"42"');
    expect(calls[0]).toContain('在忙');
    expect(calls[1]).toContain('sendChatAction');
    await adapter.stop();
  });

  it('polls updates and filters chatId', async () => {
    let polled = 0;
    const received: string[] = [];
    vi.stubGlobal('fetch', async (url: string | URL) => {
      polled += 1;
      if (String(url).includes('getUpdates')) {
        return new Response(
          JSON.stringify({
            ok: true,
            result:
              polled === 1
                ? [
                    { update_id: 1, message: { chat: { id: 42 }, text: '在干嘛' } },
                    { update_id: 2, message: { chat: { id: 99 }, text: '别人' } },
                  ]
                : [],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
    });
    const adapter = new TelegramAdapter({ token: 'T', chatId: '42', pollMs: 5 }, (text) => {
      received.push(text);
    });
    await adapter.start();
    await new Promise((r) => setTimeout(r, 30));
    await adapter.stop();
    expect(received).toEqual(['在干嘛']);
    expect(polled).toBeGreaterThanOrEqual(1);
  });
});

describe('wechat iLink adapter', () => {
  it('cannot push without context_token; gets updates and then sends', async () => {
    const calls: { url: string; body: any }[] = [];
    let polled = false;
    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
      if (String(url).endsWith('/getupdates')) {
        if (!polled) {
          polled = true;
          return new Response(
            JSON.stringify({ updates: [{ from: 'user1', context_token: 'CTX', text: '在干嘛' }] }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ updates: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const received: string[] = [];
    const adapter = new WechatILinkAdapter({ baseUrl: 'http://ilink.local', token: 'T' }, (text) => {
      received.push(text);
    });
    await adapter.send(bubble);
    expect(calls.filter((c) => c.url.endsWith('/send'))).toHaveLength(0);
    await adapter.markRead('m1', 1);
    await adapter.start();
    await new Promise((r) => setTimeout(r, 20));
    await adapter.stop();
    expect(received).toEqual(['在干嘛']);
    await adapter.send(bubble);
    const sendCall = calls.filter((c) => c.url.endsWith('/send')).at(-1)!;
    expect(sendCall.body.context_token).toBe('CTX');
    expect(sendCall.body.text).toBe('在忙');
    await adapter.typing(true);
    expect(calls.some((c) => c.url.endsWith('/sendtyping'))).toBe(true);
  });
});
