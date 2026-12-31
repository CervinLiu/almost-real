import { useCallback, useEffect, useState } from 'react';
import { apiGet, apiPost } from './api';

export default function MindPage({ personaId }: { personaId: string }) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const [injectText, setInjectText] = useState('');
  const [rewriteText, setRewriteText] = useState('');
  const [msg, setMsg] = useState('');
  const load = useCallback(async () => {
    try {
      const d = await apiGet<any>(`/api/mind/${personaId}`);
      setData(d);
      const bubbles = d.mind?.latestBubbles ?? [];
      setRewriteText(bubbles.join('\n'));
      setError('');
    } catch (e) {
      setError(`加载失败：${(e as Error).message}`);
    }
  }, [personaId]);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 6000);
    return () => window.clearInterval(timer);
  }, [load]);
  if (!data) return <div className="console-page">{error || '加载中…'}</div>;
  const s = data.state;
  const m = data.mind;
  return (
    <div className="console-page mind-page">
      <header className="topbar">
        <a href="/">← 首页</a>
        <h1>心智视图 · {s.persona.name}</h1>
        <a href={`/chat`}>聊天</a>
      </header>
      {error && <div className="error">{error}</div>}
      <div className="muted small">
        展示的是 inner 与决策 JSON，不是模型原始思维链；表达层关闭了 thinking。
      </div>
      <div className="two-col">
        <section className="panel">
          <h2>当前状态</h2>
          <div className="status-row">
            <span>
              {s.life.location} · {s.life.activity}
            </span>
            <span>精力 {s.life.energy}</span>
            <span>
              阶段 {s.relation.stage} {s.relation.stageName}
            </span>
            <span>
              心情 {s.mood.valence}/{s.mood.arousal}
            </span>
          </div>
          <div className="muted small">
            复杂度：{data.complexity} · 自我模型周：{data.selfModel?.week ?? '—'}
          </div>
          <h3>此刻心想（inner）</h3>
          <div className="inner-box">{m.inner ?? '（这条没有说话；可能是不回/已读不回）'}</div>
          <h3>决策理由</h3>
          <ul className="small">
            {m.reasons.map((r: string, i: number) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
          <div className="muted small">
            {m.generatedBy ? `生成：${m.generatedBy}` : ''} {m.noReply ? '· 已读不回' : ''}{' '}
            {m.followUp ? '· 追问' : ''} {m.proactive ? '· 主动' : ''}
          </div>
          <h3>最近消息</h3>
          <div>{m.latestBubbles.join(' / ') || '（无）'}</div>
        </section>
        <section className="panel">
          <h2>上下文仓库</h2>
          <div className="status-row">
            <span>token 预算 {data.context.tokenBudget}</span>
            <span>当前估算 {data.context.tokenUsed ?? '—'}</span>
            <span>上次实际 prompt {data.context.actualPromptTokens ?? '—'}</span>
          </div>
          <h3>L0 最近 40 条</h3>
          {data.context.l0.map((r: any, i: number) => (
            <div key={i} className="small">
              <span className="muted">{r.role === 'user' ? '他' : '她'}：</span>
              {r.gist}
            </div>
          ))}
          <h3>命中的分片</h3>
          {data.context.shards.length === 0 && <div className="muted small">没有命中分片</div>}
          {data.context.shards.map((sh: any) => (
            <div key={sh.id} className="small">
              {sh.title} · {sh.usage} · score {Number(sh.score).toFixed(3)} · {sh.reasons?.join('、')}
            </div>
          ))}
          <h3>注入的卡片</h3>
          {data.context.cards.map((c: any) => (
            <div key={c.id} className="small">
              {c.kind}：{c.content}
            </div>
          ))}
        </section>
      </div>
      <section className="panel">
        <h2>v5.1 关系动力学 · 内心 · 缺陷</h2>
        {data.v5 ? (
          <>
            <div className="status-row">
              <span>回复倾向 {data.v5.propensity}</span>
              <span>冷启动 {String(data.v5.cold_start)}</span>
              <span>目标 {data.v5.goal_served ?? '—'}</span>
              <span>危机 {data.v5.crisis?.phase ?? 'none'}</span>
            </div>
            <div className="inner-box">{data.v5.bond_summary}</div>
            <div className="muted small">Bond：{JSON.stringify(data.v5.bond)}</div>
            <div className="muted small">最近 Appraisal：{JSON.stringify(data.v5.last_appraisal)}</div>
            <div className="muted small">选择理由：{data.v5.choice_reason ?? '—'}</div>
            <h3>最近内心链（thought → appraisal → goal → action）</h3>
            {data.v5.inner_chain ? (
              <div className="inner-box">
                <div>想：{data.v5.inner_chain.thought}</div>
                <div className="small">评：{JSON.stringify(data.v5.inner_chain.appraisal)}</div>
                <div className="small">目标：{JSON.stringify(data.v5.inner_chain.goal)}</div>
                <div className="small">
                  行动：{data.v5.inner_chain.action}（{data.v5.inner_chain.reason}）
                </div>
              </div>
            ) : (
              <div className="muted small">还没有内心独白</div>
            )}
            <h3>当前目标</h3>
            {(data.v5.goals ?? []).map((g: any) => (
              <div key={g.id} className="small">
                {g.type} · 强度 {g.intensity} · 进度 {g.progress} · {g.status} · {g.reason}
              </div>
            ))}
            <h3>Claims（owner 可见 truth）</h3>
            {(data.v5.claims ?? []).map((c: any) => (
              <div key={c.id} className="small">
                {c.status} · 说法：{c.claim} · truth：{c.truth} · 动机：{c.motive}
              </div>
            ))}
            <div className="muted small">缺陷：{JSON.stringify(data.v5.flaws)}</div>
          </>
        ) : (
          <div className="muted small">旧身份没有 v5 状态</div>
        )}
      </section>
      <section className="panel">
        <h2>自我模型与自主</h2>
        <div className="inner-box">{data.selfModel?.summary ?? '（还没有自我模型；tick 后生成）'}</div>
        <div className="muted small">
          拒绝权：{data.agency.refusalRights.join('、')} · 坚持看法 {data.agency.opinionOwnership} · 主动{' '}
          {data.agency.initiative} · 情绪独立 {data.agency.moodIndependence} · 一致性{' '}
          {data.agency.consistency}
        </div>
        <div className="muted small">
          近 7 天非用户情绪起因：{data.moodCauses.nonUserDays} 天；知识库 {data.knowledgeCount} 条；秘密主题：
          {data.secrets.map((x: any) => `${x.topic}${x.revealed ? '（可揭示）' : '（未到门槛）'}`).join('、')}
          。
        </div>
      </section>
      <section className="panel">
        <h2>干预</h2>
        <div className="row wrap">
          <button
            onClick={async () => {
              await apiPost(`/api/mind/${personaId}/pause`, {});
              setMsg('已暂停');
              await load();
            }}
          >
            暂停
          </button>
          <button
            onClick={async () => {
              await apiPost(`/api/mind/${personaId}/resume`, {});
              setMsg('已继续');
              await load();
            }}
          >
            继续
          </button>
          <button
            onClick={async () => {
              const r = await apiPost<any>(`/api/mind/${personaId}/force-no-reply`, {});
              setMsg(r.note ?? '已设置强制不回');
            }}
          >
            强制下一条不回
          </button>
          <button
            onClick={async () => {
              await apiPost(`/api/mind/${personaId}/rollback`, {});
              setMsg('已回滚最后一条');
              await load();
            }}
          >
            回滚最后一条
          </button>
          <a className="button-link" href="/debug">
            重放/调试台
          </a>
        </div>
        <div className="row wrap">
          <input
            value={injectText}
            onChange={(e) => setInjectText(e.target.value)}
            placeholder="注入一条事件/消息"
          />
          <button
            onClick={async () => {
              if (!injectText.trim()) return;
              await apiPost(`/api/mind/${personaId}/inject`, { text: injectText.trim() });
              setInjectText('');
              setMsg('已注入');
              await load();
            }}
          >
            注入
          </button>
        </div>
        <label>改写最后一条（每行一个气泡）</label>
        <textarea value={rewriteText} onChange={(e) => setRewriteText(e.target.value)} rows={3} />
        <button
          disabled={!m.latestMessageId}
          onClick={async () => {
            if (!m.latestMessageId) return;
            await apiPost(`/api/mind/${personaId}/rewrite`, {
              messageId: m.latestMessageId,
              bubbles: rewriteText
                .split('\n')
                .map((x) => x.trim())
                .filter(Boolean),
            });
            setMsg('已改写');
            await load();
          }}
        >
          保存改写
        </button>
        {msg && <div className="ok-text small">{msg}</div>}
      </section>
    </div>
  );
}
