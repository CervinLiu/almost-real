export interface OutgoingBubble {
  messageId: string;
  index: number;
  total: number;
  text: string;
  at: number;
  role: string;
}

/** 适配器只做收发（send / typing / read），不写人格、不改 engine。 */
export interface Adapter {
  name: string;
  send(bubble: OutgoingBubble): Promise<void> | void;
  typing?(on: boolean): Promise<void> | void;
  markRead?(messageId: string, readAt: number): Promise<void> | void;
  start?(): Promise<void> | void;
  stop?(): Promise<void> | void;
}
