import { useCallback, useEffect, useState } from 'react';
import { apiGet, apiPost } from './api';
import type { StateSnapshot } from './types';

export default function DebugPage() {
  const [state, setState] = useState<StateSnapshot | null>(null);
  const [cost, setCost] = useState<unknown>(null);
  const [persona, setPersona] = useState<unknown>(null);
  const [interests, setInterests] = useState<unknown>(null);
  const [ooc, setOoc] = useState<unknown>(null);
  const [stage, setStage] = useState(0);
  const [replayId, setReplayId] = useState('');
  const [replayResult, setReplayResult] = useState<unknown>(null);
  const [message, setMessage] = useState('');

  const refresh = useCallback(async () => {
    try {
      const [s, c, p, i, o] = await Promise.all([
        apiGet<StateSnapshot>('/api/state'),
        apiGet('/api/debug/cost'),
        apiGet('/api/debug/persona'),
        apiGet('/api/debug/interests'),
        apiGet('/api/debug/ooc?limit=30'),
      ]);
      setState(s);
      setStage(s.relation.stage);
      setCost(c);
      setPersona(p);
      setInterests(i);
      setOoc(o);
    } catch (err) {
      setMessage((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [refresh]);

  const tick = async (): Promise<void> => {
    try {
      const result = await apiPost('/api/debug/tick', {});
      setMessage(`tick 完成：${JSON.stringify(result).slice(0, 200)}`);
      await refresh();
    } catch (err) {
      setMessage((err as Error).message);
    }
  };

  const setStageForce = async (): Promise<void> => {
    try {
      await apiPost('/api/debug/stage', { stage: Number(stage) });
      setMessage(`阶段已强制为 ${stage}`);
      await refresh();
    } catch (err) {
      setMessage((err as Error).message);
    }
  };

  const replay = async (): Promise<void> => {
    if (!replayId.trim()) return;
    try {
      const result = await apiPost('/api/debug/replay', { message_id: replayId.trim() });
      setReplayResult(result);
    } catch (err) {
      setMessage((err as Error).message);
    }
  };

  return (
    <div className="debug">
      <header className="debug-top">
        <h1>调试台</h1>
        <div className="debug-actions">
          <a href="/">← 回到聊天</a>
          <button onClick={() => void refresh()}>刷新</button>
          <button onClick={() => void tick()}>Tick 一次</button>
        </div>
      </header>
      {message && <div className="notice">{message}</div>}
      <section className="grid">
        <div className="card">
          <h2>阶段 / 状态</h2>
          <div className="row">
            <select value={stage} onChange={(e) => setStage(Number(e.target.value))}>
              {[0, 1, 2, 3, 4, 5].map((s) => (
                <option value={s} key={s}>
                  阶段 {s}
                </option>
              ))}
            </select>
            <button onClick={() => void setStageForce()}>强制阶段</button>
          </div>
          <pre>{JSON.stringify(state?.relation ?? null, null, 2)}</pre>
          <pre>{JSON.stringify(state?.mood ?? null, null, 2)}</pre>
        </div>
        <div className="card">
          <h2>成本</h2>
          <pre>{JSON.stringify(cost, null, 2)}</pre>
        </div>
        <div className="card">
          <h2>兴趣 / 观点 / 词汇 / 种子</h2>
          <pre>{JSON.stringify(interests, null, 2)}</pre>
        </div>
        <div className="card">
          <h2>人格 / 地域</h2>
          <pre>{JSON.stringify(persona, null, 2)}</pre>
        </div>
        <div className="card">
          <h2>出戏日志</h2>
          <pre>{JSON.stringify(ooc, null, 2)}</pre>
        </div>
        <div className="card">
          <h2>Replay（不投递）</h2>
          <div className="row">
            <input value={replayId} onChange={(e) => setReplayId(e.target.value)} placeholder="message_id" />
            <button onClick={() => void replay()}>重放</button>
          </div>
          <pre>{JSON.stringify(replayResult, null, 2)}</pre>
        </div>
        <div className="card wide">
          <h2>全部状态（不含 inner / system prompt）</h2>
          <pre>{JSON.stringify(state, null, 2)}</pre>
        </div>
      </section>
    </div>
  );
}
