export type StreamEventType = 'typing' | 'bubble' | 'read' | 'state' | 'message';

export interface StreamEvent {
  type: StreamEventType;
  data: Record<string, unknown>;
  at: number;
}

export class EventBus {
  private subscribers = new Set<(event: StreamEvent) => void>();

  subscribe(fn: (event: StreamEvent) => void): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }

  publish(event: StreamEvent): void {
    for (const fn of [...this.subscribers]) {
      try {
        fn(event);
      } catch {
        // 单个订阅者异常不影响其他人
      }
    }
  }

  subscriberCount(): number {
    return this.subscribers.size;
  }
}
