import type { Adapter, OutgoingBubble } from './types';
import { logJson } from '../logger';

export interface TelegramConfig {
  token: string;
  chatId: string;
  pollMs: number;
}

type IncomingHandler = (text: string) => void | Promise<void>;

/**
 * Telegram Bot 适配器：只做收发。
 * Bot API 不能伪装真人（消息带 bot 标识）、不能标记已读（markRead 为空操作）。
 * 合规提示：Telegram Bot 显示 bot 标识，不能用于伪装真人；userbot 违反 ToS。
 */
export class TelegramAdapter implements Adapter {
  name = 'telegram';
  private offset = 0;
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private cfg: TelegramConfig,
    private onMessage: IncomingHandler,
  ) {}

  private async api<T>(method: string, payload: Record<string, unknown> = {}, timeoutMs = 20000): Promise<T> {
    const res = await fetch(`https://api.telegram.org/bot${this.cfg.token}/${method}`, {
      method: payload && Object.keys(payload).length > 0 ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json' },
      body: Object.keys(payload).length > 0 ? JSON.stringify(payload) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`telegram_http_${res.status}`);
    const data = (await res.json()) as { ok?: boolean; result?: T };
    if (!data.ok) throw new Error('telegram_api_error');
    return data.result as T;
  }

  async send(bubble: OutgoingBubble): Promise<void> {
    await this.api('sendMessage', {
      chat_id: this.cfg.chatId,
      text: bubble.text,
      disable_notification: false,
    });
  }

  async typing(on: boolean): Promise<void> {
    if (!on) return;
    await this.api('sendChatAction', { chat_id: this.cfg.chatId, action: 'typing' }).catch(() => undefined);
  }

  /** Telegram Bot API 不提供已读回执；不能伪造，留空 */
  async markRead(_messageId: string, _readAt: number): Promise<void> {
    return;
  }

  async start(): Promise<void> {
    this.stopped = false;
    const poll = async (): Promise<void> => {
      if (this.stopped) return;
      try {
        const updates = await this.api<
          { update_id: number; message?: { chat?: { id: number }; text?: string } }[]
        >('getUpdates', { timeout: 25, offset: this.offset + 1 }, 30000);
        for (const update of updates) {
          this.offset = Math.max(this.offset, update.update_id);
          const msg = update.message;
          if (!msg?.text) continue;
          if (this.cfg.chatId && String(msg.chat?.id ?? '') !== this.cfg.chatId) continue;
          await this.onMessage(msg.text);
        }
      } catch (err) {
        logJson('warn', 'telegram_poll_error', { message: (err as Error).message });
      }
      if (!this.stopped) this.timer = setTimeout(poll, this.cfg.pollMs);
    };
    void poll();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }
}
