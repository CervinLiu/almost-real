import type { Adapter, OutgoingBubble } from './types';
import type { EventBus } from '../engine/events';

/** 本地 Web 适配器：只把收发事件发布到 SSE 事件总线，不包含任何人设逻辑。 */
export class LocalAdapter implements Adapter {
  name = 'local';
  constructor(private bus: EventBus) {}

  send(bubble: OutgoingBubble): void {
    this.bus.publish({
      type: 'bubble',
      data: {
        messageId: bubble.messageId,
        index: bubble.index,
        total: bubble.total,
        text: bubble.text,
        at: bubble.at,
        role: bubble.role,
      },
      at: Date.now(),
    });
  }

  typing(on: boolean, messageId = ''): void {
    this.bus.publish({ type: 'typing', data: { on, messageId }, at: Date.now() });
  }

  markRead(messageId: string, readAt: number): void {
    this.bus.publish({ type: 'read', data: { messageId, readAt }, at: Date.now() });
  }
}
