import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiGet, apiPost, formatTime } from './api';
import type { StateMessage, StateSnapshot } from './types';

interface BubbleEvent {
  messageId: string;
  index: number;
  total: number;
  text: string;
  at: number;
  role: string;
}

export default function App() {
  const [state, setState] = useState<StateSnapshot | null>(null);
  const [messages, setMessages] = useState<StateMessage[]>([]);
  const [typing, setTyping] = useState(false);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [connected, setConnected] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const applyState = useCallback((next: StateSnapshot) => {
    setState(next);
    setMessages(next.messages);
  }, []);

  useEffect(() => {
    let source: EventSource | null = null;
    let cancelled = false;
    apiGet<StateSnapshot>('/api/state')
      .then((s) => {
        if (!cancelled) applyState(s);
      })
      .catch(() => setError('连接不上本地服务'));
    source = new EventSource('/api/chat/stream');
    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);
    const on = <T,>(name: string, handler: (data: T) => void): void => {
      source?.addEventListener(name, (event) => {
        try {
          handler(JSON.parse((event as MessageEvent).data) as T);
        } catch {
          // ignore malformed event
        }
      });
    };
    on<StateSnapshot>('state', (data) => applyState(data));
    on<{ id: string; role: string; bubbles: string[]; sentAt: number; readAt: number | null }>(
      'message',
      (data) => {
        setMessages((prev) => {
          if (prev.some((m) => m.id === data.id)) return prev;
          return [
            ...prev,
            {
              id: data.id,
              role: data.role,
              bubbles: data.bubbles,
              sentAt: data.sentAt,
              deliveredAt: data.sentAt,
              readAt: data.readAt,
              meta: {},
            },
          ];
        });
      },
    );
    on<BubbleEvent>('bubble', (data) => {
      setTyping(false);
      setMessages((prev) => {
        const existing = prev.find((m) => m.id === data.messageId);
        if (existing) {
          const bubbles = [...existing.bubbles];
          bubbles.length = Math.max(bubbles.length, data.total);
          bubbles[data.index] = data.text;
          return prev.map((m) =>
            m.id === data.messageId
              ? {
                  ...m,
                  bubbles: bubbles.filter((b, i) => i <= data.index || Boolean(b)),
                  sentAt: m.sentAt ?? data.at,
                }
              : m,
          );
        }
        const bubbles: string[] = [];
        bubbles[data.index] = data.text;
        return [
          ...prev,
          {
            id: data.messageId,
            role: 'assistant',
            bubbles: [data.text],
            sentAt: data.at,
            deliveredAt: data.at,
            readAt: null,
            meta: {},
          },
        ];
      });
    });
    on<{ on: boolean; messageId?: string }>('typing', (data) => setTyping(Boolean(data.on)));
    on<{ messageId: string; readAt: number }>('read', (data) => {
      setMessages((prev) => prev.map((m) => (m.id === data.messageId ? { ...m, readAt: data.readAt } : m)));
    });
    return () => {
      cancelled = true;
      source?.close();
    };
  }, [applyState]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, typing]);

  const send = async (): Promise<void> => {
    const text = input.trim();
    if (!text || sending) return;
    setSending(true);
    setError('');
    try {
      await apiPost('/api/chat/send', { text });
      setInput('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  };

  const visibleMessages = useMemo(
    () => messages.filter((m) => m.bubbles.some((b) => Boolean(b))),
    [messages],
  );

  return (
    <div className="app">
      <header className="topbar">
        <div className="avatar">{state?.persona.name?.slice(0, 1) ?? '她'}</div>
        <div className="who">
          <div className="name">{state?.persona.name ?? '她'}</div>
          <div className="sub">
            {state
              ? `${state.relation.stageName} · ${state.life.activity} · ${state.life.location}`
              : '正在连接…'}
          </div>
        </div>
        <div className="right">
          <span className={`dot ${connected ? 'on' : ''}`} />
          <a href="/" className="debug-link">
            首页
          </a>
          <a href="/debug" className="debug-link">
            调试
          </a>
        </div>
      </header>

      <main className="messages" ref={listRef}>
        {visibleMessages.length === 0 && (
          <div className="empty">
            <p>她还没说话。</p>
            <p className="hint">发一条消息，她会在下一次看手机时看到。</p>
          </div>
        )}
        {visibleMessages.map((message) => (
          <div key={message.id} className={`msg ${message.role === 'user' ? 'mine' : 'hers'}`}>
            <div className="bubbles">
              {message.bubbles
                .filter((b) => Boolean(b))
                .map((bubble, idx) => (
                  <div className="bubble" key={`${message.id}-${idx}`}>
                    {bubble}
                  </div>
                ))}
            </div>
            <div className="meta">
              {message.role === 'user'
                ? message.readAt
                  ? `已读 ${formatTime(message.readAt)}`
                  : '已送达'
                : `${formatTime(message.sentAt)}${message.meta.proactive ? ' · 她主动找你' : ''}`}
            </div>
          </div>
        ))}
        {typing && (
          <div className="msg hers">
            <div className="bubble typing-bubble">
              <span />
              <span />
              <span />
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </main>

      {error && <div className="error">{error}</div>}
      <footer className="composer">
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="说点什么…"
          rows={1}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button onClick={() => void send()} disabled={sending || !input.trim()}>
          {sending ? '…' : '发送'}
        </button>
      </footer>
    </div>
  );
}
