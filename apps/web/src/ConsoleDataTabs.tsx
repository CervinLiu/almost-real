import { useEffect, useState } from 'react';
import { apiDelete, apiPatch, apiPost } from './api';
import { useFetch } from './ConsoleCommon';

export function GoalsTab({ pid }: { pid: string }) {
  const goals = useFetch<{
    goals: any[];
    moves: any[];
    conflicts: string | null;
    templates: Record<string, any>;
  }>(`/api/console/goals?personaId=${pid}`);
  const [selected, setSelected] = useState<string | null>(null);
  const create = async (type: string) => {
    await apiPost('/api/console/goals', { type, template: type });
    await goals.reload();
  };
  const setStatus = async (id: string, status: string) => {
    await apiPatch(`/api/console/goals/${id}`, { status });
    await goals.reload();
  };
  const data = goals.data;
  return (
    <section className="panel">
      <h2>暗线目标</h2>
      <p className="muted small">
        4 个模板：关系推进 / 习惯改变 / 自我揭示 / 明确要求。每次推进都会记录一条
        move（消息文本、意图、进度增量、自然度、风险），自然度不会超过 cap。
      </p>
      <div className="preset-row">
        {data &&
          Object.entries(data.templates ?? {}).map(([key, t]: any) => (
            <button key={key} onClick={() => void create(key)} title={t.description}>
              {t.title}
            </button>
          ))}
      </div>
      {data?.conflicts && <div className="warn-text small">{data.conflicts}</div>}
      <div className="list">
        {data?.goals.map((g) => (
          <div className="list-card" key={g.id}>
            <div className="row spread">
              <strong>
                {g.title}（{g.type}）
              </strong>
              <span className={`tag ${g.status === 'active' ? 'ok' : 'warn'}`}>{g.status}</span>
            </div>
            <div className="progress">
              <span style={{ width: `${Math.round(g.progress * 100)}%` }} />
            </div>
            <div className="muted small">
              进度 {Math.round(g.progress * 100)}% · 自然度上限 {g.naturalnessCap} · 策略：{g.strategy}
            </div>
            <div className="row wrap">
              <button onClick={() => setSelected(selected === g.id ? null : g.id)}>查看时间线</button>
              {g.status === 'active' ? (
                <button onClick={() => void setStatus(g.id, 'paused')}>暂停</button>
              ) : g.status === 'paused' ? (
                <button onClick={() => void setStatus(g.id, 'active')}>继续</button>
              ) : null}
              <button onClick={() => void setStatus(g.id, 'abandoned')}>放弃</button>
            </div>
            {selected === g.id && (
              <div className="timeline">
                {data.moves
                  .filter((m) => m.goalId === g.id)
                  .slice(-20)
                  .map((m) => (
                    <div className="timeline-item" key={m.id}>
                      <span className="muted small">{new Date(m.ts).toLocaleDateString()}</span> “
                      {m.messageText}”
                      <span className="muted small">
                        {' '}
                        · 意图 {m.intent} · +{m.progressDelta} · 自然度 {m.naturalness}
                      </span>
                    </div>
                  ))}
                {data.moves.filter((m) => m.goalId === g.id).length === 0 && (
                  <div className="muted small">还没有 move，点击调试里的 tick/模拟后生成。</div>
                )}
              </div>
            )}
          </div>
        ))}
        {data && data.goals.length === 0 && <div className="muted">还没有目标。点上面的模板创建。</div>}
      </div>
    </section>
  );
}

export function DemandsTab({ pid }: { pid: string }) {
  const demands = useFetch<{ demands: any[]; events: any[] }>(`/api/console/demands?personaId=${pid}`);
  const [text, setText] = useState('');
  const [frequency, setFrequency] = useState('once');
  const [occasion, setOccasion] = useState('');
  const [strength, setStrength] = useState(0.5);
  const create = async () => {
    if (!text.trim()) return;
    await apiPost('/api/console/demands', {
      text: text.trim(),
      frequency,
      occasion,
      reactionStrength: strength,
    });
    setText('');
    await demands.reload();
  };
  const event = async (id: string, e: string) => {
    await apiPost(`/api/console/demands/${id}/events`, { event: e });
    await demands.reload();
  };
  return (
    <section className="panel">
      <h2>要求</h2>
      <p className="muted small">同时最多 3 条活跃要求。被拒 3 次后怨气上升；补偿后下降。</p>
      <div className="row wrap">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="她想要什么，如 睡前说一声"
        />
        <select value={frequency} onChange={(e) => setFrequency(e.target.value)}>
          <option value="daily">每天</option>
          <option value="weekly">每周</option>
          <option value="once">一次</option>
        </select>
        <input value={occasion} onChange={(e) => setOccasion(e.target.value)} placeholder="场合（可选）" />
        <label className="inline-num">
          强度
          <input
            type="number"
            min={0}
            max={1}
            step={0.1}
            value={strength}
            onChange={(e) => setStrength(Number(e.target.value))}
          />
        </label>
        <button onClick={() => void create()}>添加</button>
      </div>
      <div className="list">
        {demands.data?.demands.map((d) => (
          <div className="list-card" key={d.id}>
            <div className="row spread">
              <strong>{d.text}</strong>
              <span className={`tag ${d.active ? 'ok' : 'warn'}`}>{d.active ? '活跃' : '已停'}</span>
            </div>
            <div className="muted small">
              频率 {d.frequency} · 场合 {d.occasion || '任意'} · 上次提出{' '}
              {d.lastRaisedAt ? new Date(d.lastRaisedAt).toLocaleString() : '还没'}
            </div>
            <div className="row">
              <span>怨气 {d.resentment.toFixed(2)}</span>
              <div className="progress small">
                <span style={{ width: `${Math.round(d.resentment * 100)}%` }} />
              </div>
            </div>
            <div className="row wrap">
              <button onClick={() => void event(d.id, 'rejected')}>被拒</button>
              <button onClick={() => void event(d.id, 'compensated')}>补偿</button>
              <button onClick={() => void event(d.id, 'complied')}>遵从</button>
              <button onClick={() => void event(d.id, 'raised')}>记一次提出</button>
              {d.active && (
                <button
                  onClick={async () => {
                    await apiPost(`/api/console/demands/${d.id}/deactivate`, {});
                    await demands.reload();
                  }}
                >
                  停用
                </button>
              )}
            </div>
          </div>
        ))}
        {demands.data && demands.data.demands.length === 0 && <div className="muted">还没有要求。</div>}
      </div>
      {demands.data && demands.data.events.length > 0 && (
        <>
          <h3>事件</h3>
          <div className="timeline">
            {demands.data.events.slice(0, 20).map((e) => (
              <div className="timeline-item" key={e.id}>
                {new Date(e.ts).toLocaleString()} · {e.event} {e.note}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

export function SensitiveTab({ pid }: { pid: string }) {
  const data = useFetch<{ hard: any[]; soft: any[]; taboo: any[] }>(
    `/api/console/sensitive?personaId=${pid}`,
  );
  const [category, setCategory] = useState('soft');
  const [word, setWord] = useState('');
  const [text, setText] = useState('我是AI');
  const [test, setTest] = useState<any>(null);
  const [importText, setImportText] = useState('');

  useEffect(() => {
    const t = setTimeout(async () => {
      if (!text.trim()) {
        setTest(null);
        return;
      }
      try {
        const res = await apiPost<any>('/api/console/sensitive/test', { personaId: pid, text });
        setTest(res);
      } catch {
        setTest(null);
      }
    }, 350);
    return () => clearTimeout(t);
  }, [text, pid]);

  const add = async () => {
    if (!word.trim()) return;
    await apiPost('/api/console/sensitive', { personaId: pid, category, word: word.trim() });
    setWord('');
    await data.reload();
  };
  const groups = [
    ['hard', '硬禁（自指词，绝不出现）'],
    ['soft', '软避（绕开、不说教）'],
    ['taboo', '雷区（触发冷下来/讽刺）'],
  ] as const;
  return (
    <section className="panel">
      <h2>敏感词</h2>
      <div className="two-col">
        {groups.map(([cat, label]) => (
          <div key={cat}>
            <h3>{label}</h3>
            <div className="chips">
              {(data.data?.[cat] ?? []).map((w: any) => (
                <span className="chip" key={w.id}>
                  {w.word}
                  <button
                    onClick={async () => {
                      await apiDelete(`/api/console/sensitive/${w.id}?personaId=${pid}`);
                      await data.reload();
                    }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="row">
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="hard">硬禁</option>
          <option value="soft">软避</option>
          <option value="taboo">雷区</option>
        </select>
        <input value={word} onChange={(e) => setWord(e.target.value)} placeholder="词" />
        <button onClick={() => void add()}>添加</button>
      </div>
      <h3>测试框（实时）</h3>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={2}
        placeholder="输入一句她可能会说的话"
      />
      {test && (
        <div className="test-result">
          {test.blocked ? (
            <span className="warn-text">会被拦下</span>
          ) : (
            <span className="ok-text">可以通过</span>
          )}
          {test.blocked && test.wouldRewriteTo && <div>改写为：{test.wouldRewriteTo}</div>}
          {test.tabooHit?.length > 0 && <div>命中雷区：{test.tabooHit.join('、')}</div>}
          {test.softHit?.length > 0 && <div>命中软避：{test.softHit.join('、')}</div>}
          {test.issues?.length > 0 && (
            <ul className="small">
              {test.issues.map((i: any, idx: number) => (
                <li key={idx}>
                  {i.code}（{i.severity}）：{i.detail}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="row wrap">
        <button
          onClick={async () => {
            const res = await fetch(`/api/console/sensitive/export?personaId=${pid}`);
            const blob = await res.blob();
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'sensitive.json';
            a.click();
            URL.revokeObjectURL(a.href);
          }}
        >
          导出
        </button>
        <button
          onClick={async () => {
            try {
              const items = JSON.parse(importText);
              await apiPost('/api/console/sensitive/import', { personaId: pid, items });
              setImportText('');
              await data.reload();
            } catch {
              // ignore
            }
          }}
        >
          导入
        </button>
      </div>
      <textarea
        value={importText}
        onChange={(e) => setImportText(e.target.value)}
        rows={2}
        placeholder='粘贴导出内容，如 [{"category":"soft","word":"跳槽"}]'
      />
    </section>
  );
}

export function MemoryTab({ pid }: { pid: string }) {
  const data = useFetch<any>(`/api/console/memory?personaId=${pid}`);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [summary, setSummary] = useState('');
  const [mergeIds, setMergeIds] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [retrieval, setRetrieval] = useState<any>(null);
  const [rawOpen, setRawOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const openShard = async (id: string) => {
    setSelected(id);
    const res = await fetch(`/api/console/memory/shards/${id}?personaId=${pid}`);
    const body = await res.json();
    setDetail(body);
    setSummary(body.shard?.summary ?? '');
  };
  const reload = async () => {
    await data.reload();
    if (selected) await openShard(selected);
  };
  const patchShard = async (body: any) => {
    if (!selected) return;
    await apiPatch(`/api/console/memory/shards/${selected}`, { ...body, personaId: pid });
    await reload();
  };
  const toggleMerge = (id: string) =>
    setMergeIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  return (
    <section className="panel">
      <h2>记忆</h2>
      <div className="two-col">
        <div>
          <h3>L0 最近 40 条</h3>
          <button onClick={() => setRawOpen(!rawOpen)}>{rawOpen ? '收起原文' : '展开原文'}</button>
          {rawOpen && (
            <div className="l0-raw">
              {(data.data?.rawMessages ?? []).map((m: any) => (
                <div key={m.id} className="small">
                  <span className="muted">{m.role === 'user' ? '他' : '她'}：</span>
                  {m.text}
                </div>
              ))}
            </div>
          )}
          <div className="l0-list">
            {(data.data?.l0 ?? []).slice(-40).map((r: any, i: number) => (
              <div key={i} className="small">
                <span className="muted">{r.role === 'user' ? '他' : '她'}：</span>
                {r.gist}
              </div>
            ))}
          </div>
          <h3>长期卡片 / 周总结</h3>
          {(data.data?.cards ?? []).slice(0, 12).map((c: any) => (
            <div key={c.id} className="list-item">
              <span className="small">
                {c.kind}：{c.content.slice(0, 60)}
              </span>
              <button
                onClick={async () => {
                  await apiPatch(`/api/console/memory/cards/${c.id}`, { personaId: pid, pinned: !c.pinned });
                  await data.reload();
                }}
              >
                {c.pinned ? '取消置顶' : '置顶'}
              </button>
            </div>
          ))}
          {(data.data?.weeklySummaries ?? []).map((w: any) => (
            <div key={w.week} className="small muted">
              {w.week}：{w.summary.slice(0, 80)}
            </div>
          ))}
        </div>
        <div>
          <h3>分片（{data.data?.shards?.length ?? 0}）</h3>
          <div className="list">
            {(data.data?.shards ?? []).map((s: any) => (
              <div key={s.id} className={`list-card ${selected === s.id ? 'selected' : ''}`}>
                <div className="row spread">
                  <strong>{s.title}</strong>
                  <span className={`tag ${s.state === 'active' ? 'ok' : 'warn'}`}>{s.state}</span>
                </div>
                <div className="muted small">
                  {new Date(s.startAt).toLocaleDateString()} · 重要度 {s.importance} ·{' '}
                  {s.pinned ? '已置顶' : ''}
                </div>
                <div className="row wrap">
                  <button onClick={() => void openShard(s.id)}>详情</button>
                  <label className="check-line small">
                    <input
                      type="checkbox"
                      checked={mergeIds.includes(s.id)}
                      onChange={() => toggleMerge(s.id)}
                    />{' '}
                    合并
                  </label>
                </div>
              </div>
            ))}
          </div>
          {mergeIds.length >= 2 && (
            <button
              onClick={async () => {
                await apiPost('/api/console/memory/merge', { personaId: pid, ids: mergeIds });
                setMergeIds([]);
                await data.reload();
              }}
            >
              合并所选 {mergeIds.length} 个分片
            </button>
          )}
        </div>
      </div>
      {detail && (
        <div className="shard-detail">
          <h3>分片详情：{detail.shard.title}</h3>
          <label>摘要（可编辑）</label>
          <textarea value={summary} onChange={(e) => setSummary(e.target.value)} rows={3} />
          <div className="row wrap">
            <button onClick={() => void patchShard({ summary })}>保存摘要</button>
            <button onClick={() => void patchShard({ pinned: true })}>置顶</button>
            <button onClick={() => void patchShard({ pinned: false })}>取消置顶</button>
            <button onClick={() => void patchShard({ state: 'fuzzy' })}>标记为模糊</button>
            <button
              onClick={async () => {
                await apiDelete(`/api/console/memory/shards/${selected}?personaId=${pid}`);
                setSelected(null);
                setDetail(null);
                await data.reload();
              }}
            >
              删除分片
            </button>
          </div>
          <div className="muted small">事实：{JSON.stringify(detail.shard.facts)}</div>
          <div className="muted small">未闭合：{JSON.stringify(detail.shard.openLoops)}</div>
          <div className="muted small">消息：{detail.messages.map((m: any) => m.text).join(' / ')}</div>
        </div>
      )}
      <h3>检索测试</h3>
      <div className="row">
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="如 冰水" />
        <button
          onClick={async () => {
            const res = await apiPost<any>('/api/console/memory/retrieval-test', { personaId: pid, query });
            setRetrieval(res);
          }}
        >
          检索
        </button>
      </div>
      {retrieval && (
        <div className="test-result">
          {retrieval.shards.map((s: any) => (
            <div key={s.id} className="small">
              {s.title} · {s.usage} · score {s.score?.toFixed?.(3)} · 命中原因 {s.reasons?.join('、') || '—'}
            </div>
          ))}
          {retrieval.shards.length === 0 && <div className="muted small">没有命中。</div>}
        </div>
      )}
      <div className="row wrap">
        <button
          onClick={async () => {
            const res = await fetch(`/api/console/memory/export?personaId=${pid}`);
            const blob = await res.blob();
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'memory-pack.json';
            a.click();
            URL.revokeObjectURL(a.href);
          }}
        >
          导出记忆包
        </button>
        <button
          onClick={async () => {
            try {
              const pack = JSON.parse(importText);
              await apiPost('/api/console/memory/import', { personaId: pid, pack });
              setImportText('');
              await data.reload();
            } catch {
              // ignore
            }
          }}
        >
          导入记忆包
        </button>
      </div>
      <textarea
        value={importText}
        onChange={(e) => setImportText(e.target.value)}
        rows={2}
        placeholder="粘贴记忆包 JSON"
      />
    </section>
  );
}
