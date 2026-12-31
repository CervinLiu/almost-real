import { useEffect, useState } from 'react';
import { apiGet, apiPatch, apiPost } from './api';
import { ConfigField, useFetch } from './ConsoleCommon';

const CAP_KEYS = [
  'dm',
  'group',
  'media',
  'voice',
  'typing',
  'readReceipt',
  'proactive',
  'addContact',
  'moments',
];
const CAP_LABELS: Record<string, string> = {
  dm: '私聊',
  group: '群聊',
  media: '图片',
  voice: '语音',
  typing: '输入中',
  readReceipt: '已读回执',
  proactive: '主动推送',
  addContact: '加好友',
  moments: '朋友圈',
};

export function PlatformsTab({ pid }: { pid: string }) {
  const platforms = useFetch<any>(`/api/console/platforms?personaId=${pid}`);
  const [selected, setSelected] = useState('telegram');
  const [mode, setMode] = useState<'official' | 'unofficial'>('official');
  const [caps, setCaps] = useState<Record<string, boolean>>({});
  const [acks, setAcks] = useState<Record<string, boolean>>({
    own_account: false,
    accept_risk: false,
    read_warmup: false,
  });
  const [token, setToken] = useState('');
  const [msg, setMsg] = useState('');
  const [testText, setTestText] = useState('重复内容测试');

  const data = platforms.data;
  const binding = data?.bindings?.find((b: any) => b.platform === selected);
  const catalog = data?.catalog?.find((c: any) => c.platform === selected);

  useEffect(() => {
    setMode(binding?.mode ?? 'official');
    setCaps({ ...(catalog?.capabilities ?? {}), ...(binding?.capabilities ?? {}) });
    setAcks({
      ...(binding?.acknowledgements ?? { own_account: false, accept_risk: false, read_warmup: false }),
    });
    setToken(binding?.config?.token ?? '');
  }, [selected, data]);

  const save = async () => {
    setMsg('');
    try {
      await apiPost('/api/console/platforms', {
        personaId: pid,
        platform: selected,
        mode,
        capabilities: caps,
        acknowledgements: mode === 'unofficial' ? acks : {},
        config: token ? { token } : undefined,
      });
      setMsg('已保存');
      await platforms.reload();
    } catch (e) {
      setMsg(`保存失败：${(e as Error).message}`);
    }
  };
  const official = catalog
    ? {
        exposure: catalog.officialMode?.exposure ?? catalog.exposure,
        risk: catalog.officialMode?.risk ?? catalog.risk,
      }
    : null;
  const exposure = mode === 'unofficial' ? 0.12 : (binding?.exposure ?? official?.exposure ?? 0);
  const risk = mode === 'unofficial' ? 0.85 : (binding?.risk ?? official?.risk ?? 0);
  const allAcks = acks.own_account && acks.accept_risk && acks.read_warmup;

  if (!data || !catalog) return <section className="panel">加载平台…</section>;
  return (
    <section className="panel">
      <h2>平台 / 栖息地</h2>
      <p className="muted small">
        每个平台分官方与非官方两条路：官方带
        bot/企业标识，暴露高、风险低；非官方看起来像个人，暴露低、风险高，必须勾选三项确认，且前 14
        天按正常频率的 20% 养号。未验证不会显示已连接。
      </p>
      <div className="habitat-list">
        {data.catalog.map((c: any) => {
          const b = data.bindings.find((x: any) => x.platform === c.platform);
          return (
            <div
              key={c.platform}
              className={`habitat-card ${selected === c.platform ? 'selected' : ''}`}
              onClick={() => setSelected(c.platform)}
            >
              <div className="row spread">
                <strong>{c.name}</strong>
                <span className={`tag ${b?.status === 'connected' ? 'ok' : 'warn'}`}>
                  {b?.status ?? '未绑定'}
                </span>
              </div>
              <div className="muted small">{c.note}</div>
              <div className="matrix">
                <span>暴露 {Math.round(c.exposure * 100)}%</span>
                <span>风险 {Math.round(c.risk * 100)}%</span>
                {CAP_KEYS.filter((k) => c.capabilities?.[k]).map((k) => (
                  <span key={k} className="cap">
                    {CAP_LABELS[k]}
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <div className="platform-editor">
        <h3>{catalog.name}</h3>
        {catalog.kind === 'unofficial' && (
          <div className="warn-text small">该平台只有非官方路径，需要真实账号与设备稳定网络。</div>
        )}
        <div className="row wrap">
          <label className="check-line">
            <input type="radio" checked={mode === 'official'} onChange={() => setMode('official')} />{' '}
            官方（有标识，合规）
          </label>
          <label className="check-line">
            <input type="radio" checked={mode === 'unofficial'} onChange={() => setMode('unofficial')} />{' '}
            非官方（看起来像个人，风险高）
          </label>
        </div>
        <div className="bars">
          <div className="bar-line">
            <span>暴露度</span>
            <div className="bar">
              <span style={{ width: `${Math.round(exposure * 100)}%` }} />
            </div>
            <span>{Math.round(exposure * 100)}%</span>
          </div>
          <div className="bar-line">
            <span>风险</span>
            <div className="bar risk">
              <span style={{ width: `${Math.round(risk * 100)}%` }} />
            </div>
            <span>{Math.round(risk * 100)}%</span>
          </div>
        </div>
        {catalog.kind === 'official_bot' && (
          <div className="muted small">提示：她会在这里被认出来是机器人，聊天质量再好也藏不住。</div>
        )}
        <h3>能力矩阵</h3>
        <div className="cap-grid">
          {CAP_KEYS.map((k) => (
            <label key={k} className="check-line small">
              <input
                type="checkbox"
                checked={Boolean(caps[k])}
                onChange={(e) => setCaps({ ...caps, [k]: e.target.checked })}
              />
              {CAP_LABELS[k]}
            </label>
          ))}
        </div>
        {mode === 'unofficial' && (
          <div className="ack-box">
            <div className="warn-text small">非官方需要逐项确认，三项都勾选才能保存：</div>
            <label className="check-line small">
              <input
                type="checkbox"
                checked={acks.own_account ?? false}
                onChange={(e) => setAcks({ ...acks, own_account: e.target.checked })}
              />{' '}
              这是我本人的账号，不是买来/借来的
            </label>
            <label className="check-line small">
              <input
                type="checkbox"
                checked={acks.accept_risk ?? false}
                onChange={(e) => setAcks({ ...acks, accept_risk: e.target.checked })}
              />{' '}
              我知道可能被风控、被封号，风险自担
            </label>
            <label className="check-line small">
              <input
                type="checkbox"
                checked={acks.read_warmup ?? false}
                onChange={(e) => setAcks({ ...acks, read_warmup: e.target.checked })}
              />{' '}
              我接受前 14 天每天只按 20% 频率养号
            </label>
          </div>
        )}
        {selected === 'telegram' && (
          <div className="row">
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Bot token（用于真实 getMe 测试）"
            />
          </div>
        )}
        <div className="row wrap">
          <button
            className="primary"
            disabled={mode === 'unofficial' && !allAcks}
            onClick={() => void save()}
          >
            保存
          </button>
          <button
            onClick={async () => {
              const r = await apiPost<any>(`/api/console/platforms/${selected}/test`, {
                personaId: pid,
                token: token || undefined,
              });
              setMsg(r.ok ? '连接成功' : `未验证：${r.error ?? r.note ?? '需要真实账号'}`);
              await platforms.reload();
            }}
          >
            连接 / 测试
          </button>
          <button
            onClick={async () => {
              const r = await apiPost<any>(`/api/console/platforms/${selected}/send-test`, {
                personaId: pid,
                text: testText,
              });
              setMsg(r.allowed ? '允许发送' : `已拦截：${r.reason}${r.warmup ? '（养号期）' : ''}`);
            }}
          >
            发送防护测试
          </button>
          <button
            onClick={async () => {
              await apiPost('/api/console/platforms/primary', { personaId: pid, platform: selected });
              setMsg('已切换主栖息地');
              await platforms.reload();
            }}
          >
            设为当前栖息地
          </button>
          <button
            onClick={async () => {
              try {
                const r = await apiPost<any>('/api/console/platforms/migrate', {
                  personaId: pid,
                  platform: selected,
                });
                setMsg(
                  r.ok
                    ? `迁移成功；关系保留 ${r.relationPreserved}，记忆保留 ${r.memoryPreserved}`
                    : `迁移失败：${r.error}`,
                );
              } catch (e) {
                setMsg(`迁移失败：${(e as Error).message}`);
              }
              await platforms.reload();
            }}
          >
            迁移到这里
          </button>
          <button
            onClick={async () => {
              await apiPost(`/api/console/platforms/${selected}/kick`, {
                personaId: pid,
                reason: 'manual_kick',
              });
              setMsg('已模拟被踢下线：停止发送并告警，不会自动重试');
              await platforms.reload();
            }}
          >
            模拟被踢下线
          </button>
        </div>
        <div className="row">
          <input value={testText} onChange={(e) => setTestText(e.target.value)} placeholder="防护测试文本" />
        </div>
        {msg && <div className="test-result">{msg}</div>}
        <div className="muted small">
          {binding
            ? `当前绑定：${binding.status} · 模式 ${binding.mode} · 养号起点 ${binding.warmupStart ? new Date(binding.warmupStart).toLocaleDateString() : '无'} · 最近错误 ${binding.lastError ?? '无'}`
            : '这个平台还没有绑定；点击“保存”创建。'}
          {binding?.status === 'degraded' && ' · 已降级'}
        </div>
        {binding?.status === 'error' && (
          <div className="warn-text small">错误状态：停止发送与自动重试，需要手动重新测试连接。</div>
        )}
        <h3>平台日志</h3>
        <div className="timeline">
          {data.events.slice(0, 20).map((e: any) => (
            <div key={e.id} className="timeline-item small">
              {new Date(e.ts).toLocaleString()} · {e.platform} · {e.event} · {e.detail}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function ModelTab({ cfg, deviations, sources, patch, pid }: any) {
  const health = useFetch<any>(`/health?personaId=${pid}`);
  const cost = useFetch<any>(`/api/debug/cost?personaId=${pid}`);
  const calls = useFetch<any>(`/api/console/model/calls?personaId=${pid}`);
  const [apiKey, setApiKey] = useState('');
  const [testMsg, setTestMsg] = useState('');
  return (
    <section className="panel">
      <h2>模型</h2>
      <div className="two-col">
        <ConfigField
          label="提供方"
          path="model.provider"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          options={[
            { value: 'mock', label: 'mock（本地确定性）' },
            { value: 'openai-compat', label: 'OpenAI 兼容' },
          ]}
        />
        <ConfigField
          label="Base URL"
          path="model.baseUrl"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
        />
        <ConfigField
          label="模型名"
          path="model.model"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
        />
        <ConfigField
          label="API Key 环境变量名"
          path="model.apiKeyEnv"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
        />
        <ConfigField
          label="关闭 thinking"
          path="model.thinkingOff"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          type="json"
        />
        <ConfigField
          label="decide 温度"
          path="model.temperatures.decide"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          type="number"
        />
        <ConfigField
          label="express 温度"
          path="model.temperatures.express"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          type="number"
        />
        <ConfigField
          label="max tokens"
          path="model.maxTokens"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          type="number"
        />
        <ConfigField
          label="超时 ms"
          path="model.timeoutMs"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          type="number"
        />
        <ConfigField
          label="重试次数"
          path="model.retries"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          type="number"
        />
        <ConfigField
          label="备用模型"
          path="model.fallbackModel"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
        />
        <ConfigField
          label="每日成本上限（元）"
          path="model.dailyCostCapCny"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          type="number"
        />
      </div>
      <div className="muted small">
        API Key 不写数据库；只存环境变量名，密钥写入本机 `.env` 并以 0600 权限保存。
      </div>
      <div className="row">
        <input
          type="password"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder="测试/写入 key（可选）"
        />
        <button
          onClick={async () => {
            const r = await apiPost<any>('/api/console/model/test', {
              ...cfg.model,
              apiKey: apiKey || undefined,
            });
            setTestMsg(r.ok ? `连接成功（${r.latencyMs ?? 0}ms）` : `连接失败：${r.error}`);
          }}
        >
          测试连接
        </button>
      </div>
      {testMsg && <div className="test-result">{testMsg}</div>}
      <h3>运行状态</h3>
      {health.data && (
        <div className="status-row">
          <span>
            provider：{health.data.providerSetting} / {health.data.provider}
          </span>
          <span>model：{health.data.model}</span>
          <span>今天花费：¥{Number(cost.data?.personaTodayCostCny ?? 0).toFixed(4)}</span>
          <span>日上限：¥{health.data.dailyCostCapCny}</span>
          <span className={health.data.costCapReached ? 'warn-text' : 'ok-text'}>
            {health.data.costCapReached ? '已触顶，自动限流' : '未触顶'}
          </span>
        </div>
      )}
      <h3>成本（按天 / 层 / 模型）</h3>
      <div className="two-col">
        <div>
          <div className="muted small">按层</div>
          {cost.data?.byLayer &&
            Object.entries(cost.data.byLayer).map(([k, v]: any) => (
              <div key={k} className="small">
                {k}：{v.calls ?? 0} 次 · ¥{Number(v.costCny ?? v.cost ?? 0).toFixed(4)}
              </div>
            ))}
          <div className="muted small">按模型</div>
          {(cost.data?.byModel ?? []).map((m: any) => (
            <div key={m.model} className="small">
              {m.model}：{m.calls} 次 · ¥{Number(m.cost).toFixed(4)}
            </div>
          ))}
          <div className="muted small">按天（近 14 天）</div>
          {(cost.data?.byDay ?? []).map((d: any) => (
            <div key={d.day} className="small">
              {d.day}：{d.calls} 次 · ¥{Number(d.cost).toFixed(4)}
            </div>
          ))}
        </div>
        <div>
          <div className="muted small">逐次调用明细（最近 50 条）</div>
          <div className="table-like">
            {(calls.data?.items ?? []).map((c: any) => (
              <div key={c.id} className="small call-row">
                <span>
                  {new Date(c.ts).toLocaleTimeString()} {c.layer}
                </span>
                <span>
                  in {c.promptTokens} / out {c.completionTokens}
                </span>
                <span>¥{Number(c.costCny).toFixed(5)}</span>
                <span>{c.latencyMs}ms</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

export function PromptsTab({ pid }: { pid: string }) {
  const prompts = useFetch<any>(`/api/console/prompts?personaId=${pid}`);
  const [constitutionOverride, setConstitutionOverride] = useState('');
  const [express, setExpress] = useState('');
  const [rules, setRules] = useState('{}');
  const [msg, setMsg] = useState('');
  const [kind, setKind] = useState('decide');
  const [text, setText] = useState('在干嘛');
  const [preview, setPreview] = useState<any>(null);
  const [diff, setDiff] = useState<any>(null);
  useEffect(() => {
    if (!prompts.data) return;
    setConstitutionOverride(prompts.data.constitutionOverride ?? '');
    setExpress(prompts.data.expressTemplateOverride ?? '');
    setRules(JSON.stringify(prompts.data.reviewRulesEnabled ?? {}, null, 2));
  }, [prompts.data]);
  if (!prompts.data) return <section className="panel">加载提示词…</section>;
  return (
    <section className="panel">
      <h2>提示词</h2>
      <p className="muted small">
        宪法只读；每个身份可追加 override，不覆盖原文。预览与真实调用使用同一装配与同一 token
        估算器；可回滚版本。
      </p>
      <h3>宪法（只读）</h3>
      <pre className="code-block">{prompts.data.constitution}</pre>
      <h3>本机追加（追加到 system，不覆盖宪法）</h3>
      <textarea
        value={constitutionOverride}
        onChange={(e) => setConstitutionOverride(e.target.value)}
        rows={4}
        placeholder="她的人设补充、说话边界、禁止事项…"
      />
      <h3>表达追加</h3>
      <textarea value={express} onChange={(e) => setExpress(e.target.value)} rows={3} />
      <h3>审查软规则开关（JSON）</h3>
      <textarea value={rules} onChange={(e) => setRules(e.target.value)} rows={2} />
      <div className="row wrap">
        <button
          className="primary"
          onClick={async () => {
            try {
              await apiPatch('/api/console/prompts', {
                personaId: pid,
                constitutionOverride,
                expressTemplateOverride: express,
                reviewRulesEnabled: JSON.parse(rules || '{}'),
              });
              setMsg('已保存并记录版本');
              await prompts.reload();
            } catch (e) {
              setMsg(`保存失败：${(e as Error).message}`);
            }
          }}
        >
          保存并记录版本
        </button>
        {msg && <span className="muted small">{msg}</span>}
      </div>
      <h3>渲染预览</h3>
      <div className="row">
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="decide">决策 decide</option>
          <option value="express">表达 express</option>
        </select>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="他刚才说…" />
        <button
          onClick={async () => {
            const r = await apiPost<any>('/api/console/prompts/preview', { personaId: pid, kind, text });
            setPreview(r);
          }}
        >
          渲染
        </button>
      </div>
      {preview && (
        <div className="preview-box">
          <div className="muted small">
            tokens：{preview.tokens} · 模型 {preview.provider}/{preview.model}
          </div>
          <div className="muted small">{preview.tokenNote}</div>
          <details open>
            <summary>system</summary>
            <pre className="code-block">{preview.system}</pre>
          </details>
          <details>
            <summary>user</summary>
            <pre className="code-block">{preview.user}</pre>
          </details>
        </div>
      )}
      <h3>版本历史</h3>
      <div className="list">
        {prompts.data.versions.map((v: any) => (
          <div key={v.id} className="list-item">
            <span className="small">
              {new Date(v.createdAt).toLocaleString()} · {v.kind} {v.active ? '· 当前' : ''}
            </span>
            <div className="row wrap">
              <button
                onClick={async () => {
                  const r = await apiGet<any>(`/api/console/prompts/versions/${v.id}/diff?personaId=${pid}`);
                  setDiff(r);
                }}
              >
                查看 diff
              </button>
              <button
                onClick={async () => {
                  await apiPost(`/api/console/prompts/versions/${v.id}/rollback`, { personaId: pid });
                  await prompts.reload();
                }}
              >
                回滚
              </button>
            </div>
          </div>
        ))}
      </div>
      {diff && (
        <div className="test-result">
          <div className="warn-text small">移除：{diff.removed?.join(' / ') || '无'}</div>
          <div className="ok-text small">新增：{diff.added?.join(' / ') || '无'}</div>
        </div>
      )}
    </section>
  );
}

export function DebugTab({ pid }: { pid: string }) {
  const state = useFetch<any>(`/api/state?personaId=${pid}`);
  const cost = useFetch<any>(`/api/debug/cost?personaId=${pid}`);
  const ooc = useFetch<any>(`/api/debug/ooc?limit=50&personaId=${pid}`);
  const [msg, setMsg] = useState('');
  const [mood, setMood] = useState({ valence: 0, arousal: 0.4, irritation: 0, sarcasmStage: 0 });
  const [days, setDays] = useState(3);
  const [sim, setSim] = useState<any>(null);
  const [replay, setReplay] = useState<any>(null);
  const [replayId, setReplayId] = useState('');
  const reload = async () => {
    await state.reload();
    await cost.reload();
    await ooc.reload();
  };
  return (
    <section className="panel">
      <h2>调试</h2>
      <div className="status-row">
        <span>
          阶段：{state.data?.relation?.stage} {state.data?.relation?.stageName}
        </span>
        <span>
          心情 valence {state.data?.mood?.valence} / arousal {state.data?.mood?.arousal} / 烦躁{' '}
          {state.data?.mood?.irritation} / 讽刺 {state.data?.mood?.sarcasmStage}
        </span>
        <span>成本 ¥{Number(cost.data?.totalCostCny ?? 0).toFixed(4)}</span>
      </div>
      <h3>强制阶段</h3>
      <div className="row wrap">
        {[0, 1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            onClick={async () => {
              await apiPost('/api/debug/stage', { personaId: pid, stage: n });
              setMsg(`已强制 ${n} 阶`);
              await reload();
            }}
          >
            {n}
          </button>
        ))}
      </div>
      <h3>强制心情</h3>
      <div className="row wrap">
        {['valence', 'arousal', 'irritation', 'sarcasmStage'].map((k) => (
          <label key={k} className="inline-num small">
            {k}
            <input
              type="number"
              step={k === 'sarcasmStage' ? 1 : 0.1}
              value={(mood as any)[k]}
              onChange={(e) => setMood({ ...mood, [k]: Number(e.target.value) })}
            />
          </label>
        ))}
        <button
          onClick={async () => {
            await apiPost('/api/debug/force-mood', { personaId: pid, mood });
            setMsg('心情已强制');
            await reload();
          }}
        >
          应用
        </button>
      </div>
      <h3>模拟 N 天</h3>
      <div className="row">
        <input
          type="number"
          min={1}
          max={60}
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
        />
        <button
          onClick={async () => {
            const r = await apiPost<any>('/api/debug/simulate', { personaId: pid, days });
            setSim(r);
            await reload();
          }}
        >
          模拟
        </button>
        <span className="muted small">从明天起每天 5 个时间点推进；会真实写入消息/日程/调用记录。</span>
      </div>
      {sim && (
        <div className="test-result">
          <div className="small">
            模拟 {sim.days} 天，新增消息 {sim.messages} 条，成本 ¥{Number(sim.costCny).toFixed(4)}
          </div>
          <div className="table-like">
            {sim.timeline.map((t: any) => (
              <div key={t.date} className="small call-row">
                <span>{t.date}</span>
                <span>{t.messages} 条</span>
                <span>阶段 {t.stage}</span>
                <span>XP {t.xp}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      <h3>重放消息（五步中间结果）</h3>
      <div className="row">
        <select value={replayId} onChange={(e) => setReplayId(e.target.value)}>
          <option value="">选择一条用户消息</option>
          {(state.data?.messages ?? [])
            .filter((m: any) => m.role === 'user')
            .slice(-30)
            .map((m: any) => (
              <option key={m.id} value={m.id}>
                {new Date(m.sentAt).toLocaleString()} · {m.bubbles.join(' ').slice(0, 30)}
              </option>
            ))}
        </select>
        <button
          disabled={!replayId}
          onClick={async () => {
            const r = await apiPost<any>('/api/debug/replay', { personaId: pid, message_id: replayId });
            setReplay(r);
          }}
        >
          重放
        </button>
      </div>
      {replay && (
        <div className="replay-steps">
          {['perception', 'retrieval', 'decision', 'expression', 'review'].map((k) => (
            <details key={k} open={k === 'decision' || k === 'review'}>
              <summary>{k}</summary>
              <pre className="code-block">
                {JSON.stringify(replay.steps?.[k] ?? '(该消息没有此步骤)', null, 2)}
              </pre>
            </details>
          ))}
        </div>
      )}
      <h3>OOC 日志</h3>
      <div className="muted small">
        共 {ooc.data?.items?.length ?? 0} 条；按类别：
        {JSON.stringify(
          (ooc.data?.items ?? []).reduce((acc: Record<string, number>, i: any) => {
            acc[i.category] = (acc[i.category] ?? 0) + 1;
            return acc;
          }, {}),
        )}
      </div>
      <div className="timeline">
        {(ooc.data?.items ?? []).slice(0, 20).map((i: any) => (
          <div key={i.id} className="timeline-item small">
            {new Date(i.createdAt).toLocaleString()} · {i.category} · {i.note}
          </div>
        ))}
      </div>
      {msg && <div className="test-result">{msg}</div>}
    </section>
  );
}

export function PackTab({ pid, refresh }: { pid: string; refresh: () => Promise<void> }) {
  const versions = useFetch<any>(`/api/console/versions?personaId=${pid}`);
  const [diff, setDiff] = useState<any>(null);
  const [preview, setPreview] = useState<any>(null);
  const [base64, setBase64] = useState('');
  const [cloneName, setCloneName] = useState('');
  const [msg, setMsg] = useState('');
  return (
    <section className="panel">
      <h2>版本与人格包</h2>
      <p className="muted small">
        人格包 zip：manifest / persona.yaml / style_bank.jsonl / few_shots.jsonl / prompts/overrides.md /
        assets / version.json。可导出全部配置与风格库，导入时先预览、再应用。
      </p>
      <h3>配置版本</h3>
      <div className="list">
        {versions.data?.versions?.map((v: any) => (
          <div key={v.version} className="list-item">
            <span className="small">
              v{v.version} · {new Date(v.createdAt).toLocaleString()} · {v.summary}
            </span>
            <div className="row wrap">
              <button
                onClick={async () => {
                  const r = await apiGet<any>(`/api/console/versions/${v.version}/diff?personaId=${pid}`);
                  setDiff(r);
                }}
              >
                diff
              </button>
              <button
                onClick={async () => {
                  await apiPost('/api/console/rollback', { personaId: pid, version: v.version });
                  setMsg(`已回滚到 v${v.version}`);
                  await versions.reload();
                  await refresh();
                }}
              >
                回滚
              </button>
            </div>
          </div>
        ))}
      </div>
      {diff && (
        <div className="test-result">
          {diff.changes.map((c: any) => (
            <div key={c.path} className="small">
              {c.path}: {JSON.stringify(c.current)} → {JSON.stringify(c.target)}
            </div>
          ))}
        </div>
      )}
      <h3>人格包</h3>
      <div className="row wrap">
        <a className="button-link" href={`/api/console/packs/export?personaId=${pid}`}>
          导出 zip
        </a>
        <button
          onClick={async () => {
            const res = await fetch(`/api/console/packs/export?personaId=${pid}`);
            const blob = await res.blob();
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `persona-${pid}.pack.zip`;
            a.click();
            URL.revokeObjectURL(a.href);
          }}
        >
          下载 zip
        </button>
      </div>
      <label>导入（选择 zip 或粘贴 base64）</label>
      <input
        type="file"
        accept=".zip"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          const b = new Uint8Array(await f.arrayBuffer());
          let bin = '';
          b.forEach((x) => (bin += String.fromCharCode(x)));
          setBase64(btoa(bin));
        }}
      />
      <textarea
        value={base64}
        onChange={(e) => setBase64(e.target.value)}
        rows={2}
        placeholder="或粘贴 zip 的 base64"
      />
      <div className="row wrap">
        <button
          disabled={!base64}
          onClick={async () => {
            const r = await apiPost<any>('/api/console/packs/import', { dataBase64: base64, apply: false });
            setPreview(r.preview);
            setMsg('已解析，预览如下；尚未应用');
          }}
        >
          校验并预览
        </button>
        <button
          disabled={!base64 || !preview}
          onClick={async () => {
            const r = await apiPost<any>('/api/console/packs/import', {
              dataBase64: base64,
              apply: true,
              name: `${preview?.name ?? '导入'}（导入）`,
            });
            setMsg(`已应用为新身份 ${r.identity?.name}`);
            setBase64('');
            await refresh();
          }}
        >
          应用为新身份
        </button>
      </div>
      {preview && (
        <div className="test-result small">
          预览：{preview.name}，{preview.age} 岁，{preview.city} · {preview.job}；风格库{' '}
          {preview.styleBankSize} 条；文件 {preview.files.length} 个
        </div>
      )}
      {msg && <div className="ok-text small">{msg}</div>}
      <h3>克隆人格（不含记忆/关系）</h3>
      <div className="row">
        <input value={cloneName} onChange={(e) => setCloneName(e.target.value)} placeholder="新身份名字" />
        <button
          onClick={async () => {
            if (!cloneName.trim()) return;
            const r = await apiPost<any>(`/api/identities/${pid}/clone`, { name: cloneName.trim() });
            setMsg(`已克隆：${r.identity?.name}（记忆与关系不复制）`);
            setCloneName('');
            await refresh();
          }}
        >
          克隆
        </button>
      </div>
      <div className="muted small">
        <a href="/workshop">打开人格工坊</a>（从文档生成人格包 + 20 条预览 + 应用）
      </div>
    </section>
  );
}
