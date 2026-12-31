import type { Adapter, OutgoingBubble } from './types';

/** 把事件广播给多个适配器；engine 只依赖 Adapter 接口 */
export class CompositeAdapter implements Adapter {
  name = 'composite';
  readonly adapters: Adapter[] = [];

  add(adapter: Adapter): void {
    this.adapters.push(adapter);
  }

  async send(bubble: OutgoingBubble): Promise<void> {
    for (const adapter of this.adapters) {
      try {
        await adapter.send(bubble);
      } catch {
        // 单个适配器失败不影响其他
      }
    }
  }

  async typing(on: boolean): Promise<void> {
    for (const adapter of this.adapters) {
      try {
        await adapter.typing?.(on);
      } catch {
        // ignore
      }
    }
  }

  async markRead(messageId: string, readAt: number): Promise<void> {
    for (const adapter of this.adapters) {
      try {
        await adapter.markRead?.(messageId, readAt);
      } catch {
        // ignore
      }
    }
  }

  async start(): Promise<void> {
    for (const adapter of this.adapters) {
      try {
        await adapter.start?.();
      } catch {
        // ignore
      }
    }
  }

  async stop(): Promise<void> {
    for (const adapter of this.adapters) {
      try {
        await adapter.stop?.();
      } catch {
        // ignore
      }
    }
  }
}
