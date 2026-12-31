import type { Adapter, OutgoingBubble } from './types';
import { logJson } from '../logger';

export interface WechatILinkConfig {
  baseUrl: string;
  token: string;
  pollTimeoutSec?: number;
}

type IncomingHandler = (text: string) => void | Promise<void>;

interface ContextState {
  to: string;
  contextToken: string;
}

/**
 * 微信 iLink（ClawBot）适配器：仅定义协议形状与收发边界，不内置任何人设逻辑。
 *
 * 平台约束（必须写清）：
 * - 仅 iOS；仅私聊；不能主动推送（必须有他先发来的 context_token）；
 * - 不能加好友、发朋友圈、改头像昵称；一个微信一个实例；
 * - 没有已读回执（markRead 为空操作）。
 *
 * 注意：iLink 的私有接口与凭据随账号/版本变化，本适配器通过 WECHAT_ILINK_BASE_URL/TOKEN 接入；
 * 未经真实账号验证前不要宣称可用（见 docs/DEPLOYMENT.md 的“未验证”声明）。
 */
export class WechatILinkAdapter implements Adapter {
  name = 'wechat-ilink';
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;
  private contexts = new Map<string, ContextState>();

  constructor(
    private cfg: WechatILinkConfig,
    private onMessage: IncomingHandler,
  ) {}

  private async request<T>(method: string, path: string, payload?: Record<string, unknown>): Promise<T> {
    const url = `${this.cfg.baseUrl.replace(/\/$/, '')}${path}`;
    const res = await fetch(url, {
      method,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.cfg.token}`,
      },
      body: payload ? JSON.stringify(payload) : undefined,
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`wechat_ilink_http_${res.status}`);
    return (await res.json()) as T;
  }

  /** 登录二维码：由外部渲染；本方法返回服务端响应 */
  async loginQr(): Promise<unknown> {
    return this.request('POST', '/qr', { token: this.cfg.token });
  }

  async send(bubble: OutgoingBubble): Promise<void> {
    const state = this.contexts.get('default');
    if (!state?.contextToken) {
      // 不能主动推送：没有他发来的 context_token 时拒绝发送
      logJson('warn', 'wechat_no_context_token', {});
      return;
    }
    await this.request('POST', '/send', {
      token: this.cfg.token,
      to: state.to,
      context_token: state.contextToken,
      text: bubble.text,
    });
  }

  async typing(on: boolean): Promise<void> {
    const state = this.contexts.get('default');
    if (!state?.contextToken) return;
    await this.request('POST', '/sendtyping', {
      token: this.cfg.token,
      context_token: state.contextToken,
      status: on ? 1 : 0,
    }).catch(() => undefined);
  }

  /** 平台不提供已读回执 */
  async markRead(_messageId: string, _readAt: number): Promise<void> {
    return;
  }

  async start(): Promise<void> {
    this.stopped = false;
    const poll = async (): Promise<void> => {
      if (this.stopped) return;
      try {
        const data = await this.request<{
          updates?: { from?: string; context_token?: string; text?: string; ts?: number }[];
        }>('POST', '/getupdates', {
          token: this.cfg.token,
          timeout: this.cfg.pollTimeoutSec ?? 25,
        });
        for (const u of data.updates ?? []) {
          if (!u.text) continue;
          if (u.from) {
            this.contexts.set('default', { to: u.from, contextToken: u.context_token ?? '' });
          }
          await this.onMessage(u.text);
        }
      } catch (err) {
        logJson('warn', 'wechat_poll_error', { message: (err as Error).message });
      }
      if (!this.stopped) this.timer = setTimeout(poll, 2000);
    };
    void poll();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }
}
